"use client";

/**
 * محرك العمل دون اتصال (Offline-First) — SuperBiz Universal ERP (Phase 8).
 * يحفظ العمليات المعلّقة في IndexedDB مع fallback آمن إلى localStorage عند القيود البيئية.
 * يضمن Idempotency عبر clientOpId فريد لكل عملية ويكشف التعارضات عند المزامنة مع /api/sync.
 */

export type OfflineOpType = "SALE" | "EXPENSE";

export interface OfflineOperation {
  clientOpId: string;
  opType: OfflineOpType;
  clientTimestamp: string;
  payload: Record<string, unknown>;
  status: "PENDING" | "SYNCED" | "CONFLICT" | "ERROR";
  conflict?: string;
  entityId?: string;
}

const DB_NAME = "superbiz_erp_offline_v1";
const STORE_NAME = "queue";
const LS_KEY = "superbiz_erp_offline_queue_v1";
const DEVICE_KEY = "superbiz_erp_device_id";

export function getDeviceId(): string {
  if (typeof window === "undefined") return "server";
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "clientOpId" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readLs(): OfflineOperation[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) || "[]") as OfflineOperation[];
  } catch {
    return [];
  }
}

function writeLs(ops: OfflineOperation[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(ops));
  } catch {
    // ignore quota errors
  }
}

export async function listOfflineOps(): Promise<OfflineOperation[]> {
  const db = await openIdb();
  if (!db) return readLs();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as OfflineOperation[]) || []);
      req.onerror = () => resolve(readLs());
    } catch {
      resolve(readLs());
    }
  });
}

export async function enqueueOfflineOp(
  opType: OfflineOpType,
  payload: Record<string, unknown>
): Promise<OfflineOperation> {
  const op: OfflineOperation = {
    clientOpId: `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    opType,
    clientTimestamp: new Date().toISOString(),
    payload,
    status: "PENDING",
  };
  const db = await openIdb();
  if (!db) {
    const all = readLs();
    all.push(op);
    writeLs(all);
    return op;
  }
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(op);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  return op;
}

export async function updateOfflineOp(op: OfflineOperation): Promise<void> {
  const db = await openIdb();
  if (!db) {
    const all = readLs().map((x) => (x.clientOpId === op.clientOpId ? op : x));
    writeLs(all);
    return;
  }
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(op);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function removeOfflineOp(clientOpId: string): Promise<void> {
  const db = await openIdb();
  if (!db) {
    writeLs(readLs().filter((x) => x.clientOpId !== clientOpId));
    return;
  }
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(clientOpId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function runOfflineSync(): Promise<{
  applied: number;
  duplicates: number;
  conflicts: number;
  errors: number;
  remaining: number;
}> {
  const all = await listOfflineOps();
  const pending = all.filter((o) => o.status === "PENDING");
  if (pending.length === 0) {
    return { applied: 0, duplicates: 0, conflicts: 0, errors: 0, remaining: 0 };
  }

  const res = await fetch("/api/sync", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      deviceId: getDeviceId(),
      operations: pending.map((o) => ({
        clientOpId: o.clientOpId,
        opType: o.opType,
        clientTimestamp: o.clientTimestamp,
        payload: o.payload,
      })),
    }),
  });

  if (!res.ok) {
    throw new Error(`SYNC_HTTP_${res.status}`);
  }

  const data = (await res.json()) as {
    applied: number;
    duplicates: number;
    conflicts: number;
    errors: number;
    results: Array<{
      clientOpId: string;
      status: "APPLIED" | "DUPLICATE" | "CONFLICT" | "ERROR";
      entityId?: string;
      conflict?: string;
    }>;
  };

  for (const r of data.results) {
    const match = pending.find((p) => p.clientOpId === r.clientOpId);
    if (!match) continue;
    if (r.status === "APPLIED" || r.status === "DUPLICATE") {
      await removeOfflineOp(r.clientOpId);
    } else {
      await updateOfflineOp({
        ...match,
        status: r.status === "CONFLICT" ? "CONFLICT" : "ERROR",
        conflict: r.conflict,
      });
    }
  }

  const after = await listOfflineOps();
  return {
    applied: data.applied,
    duplicates: data.duplicates,
    conflicts: data.conflicts,
    errors: data.errors,
    remaining: after.filter((o) => o.status === "PENDING").length,
  };
}
