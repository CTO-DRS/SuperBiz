import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit, withIdempotency } from "@/lib/erp/audit";
import { postStrictJournal } from "@/lib/erp/accounting";
import { ACCOUNTS } from "@/lib/journal";
import { parseJsonWith, employeeCreateSchema, payrollRunSchema } from "@/lib/schemas";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "hr:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const [employees, payrollRuns] = await Promise.all([
    db.employee.findMany({ where: { companyId }, orderBy: { code: "asc" } }),
    db.payrollRun.findMany({ where: { companyId }, orderBy: { periodMonth: "desc" }, take: 24 }),
  ]);

  return NextResponse.json({ employees, payrollRuns });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "hr:write");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  const raw = await req.json().catch(() => null);
  const action = raw && typeof raw === "object" && "action" in raw ? String((raw as { action: unknown }).action) : "create_employee";

  return withIdempotency(req, ctx.companyId, `POST:/api/hr:${action}`, async () => {
    await ensureSeed(ctx.companyId);

    try {
      if (action === "create_employee") {
        const parsed = parseJsonWith(employeeCreateSchema, raw);
        if (!parsed.ok) return parsed.res;
        const b = parsed.data;
        const emp = await db.employee.create({
          data: {
            companyId: ctx.companyId,
            branchId: ctx.branchId,
            code: b.code,
            fullName: b.fullName,
            jobTitle: b.jobTitle ?? "موظف",
            department: b.department ?? "عام",
            baseSalary: b.baseSalary,
            allowances: b.allowances ?? 0,
            deductions: b.deductions ?? 0,
            bankIban: b.bankIban ?? null,
          },
        });
        await recordAudit(db, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          actor: ctx.actor,
          actorRole: ctx.role,
          action: "CREATE_EMPLOYEE",
          entityType: "Employee",
          entityId: emp.id,
          after: { code: emp.code, fullName: emp.fullName, baseSalary: emp.baseSalary },
          ip: ctx.ip,
        });
        return NextResponse.json({ employee: emp }, { status: 201 });
      }

      if (action === "run_payroll") {
        const parsed = parseJsonWith(payrollRunSchema, raw);
        if (!parsed.ok) return parsed.res;
        const b = parsed.data;

        const existing = await db.payrollRun.findUnique({
          where: { companyId_periodMonth: { companyId: ctx.companyId, periodMonth: b.periodMonth } },
        });
        if (existing) {
          return NextResponse.json({ error: `تم صرف مسير الرواتب لشهر ${b.periodMonth} مسبقًا` }, { status: 409 });
        }

        const activeEmps = await db.employee.findMany({ where: { companyId: ctx.companyId, active: true } });
        if (activeEmps.length === 0) {
          return NextResponse.json({ error: "لا يوجد موظفون نشطون لتشغيل مسير الرواتب" }, { status: 400 });
        }

        const run = await db.$transaction(async (tx) => {
          let totalGross = 0;
          let totalDeductions = 0;
          const details = activeEmps.map((e) => {
            const gross = e.baseSalary + e.allowances;
            const net = Math.max(0, gross - e.deductions);
            totalGross += gross;
            totalDeductions += e.deductions;
            return {
              employeeId: e.id,
              code: e.code,
              fullName: e.fullName,
              baseSalary: e.baseSalary,
              allowances: e.allowances,
              deductions: e.deductions,
              net,
            };
          });
          const totalNet = details.reduce((s, d) => s + d.net, 0);

          let cashAccount: string = ACCOUNTS.BANK;
          if (b.treasuryId) {
            const tAcc = await tx.treasuryAccount.findFirst({ where: { id: b.treasuryId, companyId: ctx.companyId } });
            if (tAcc) cashAccount = tAcc.accountCode;
          }

          const je = await postStrictJournal(tx, {
            companyId: ctx.companyId,
            branchId: ctx.branchId,
            date: new Date(),
            memo: `مسير رواتب شهر ${b.periodMonth} (${activeEmps.length} موظف)`,
            refType: "PAYROLL",
            refId: b.periodMonth,
            actor: ctx.actor,
            actorRole: ctx.role,
            userId: ctx.userId,
            lines: [
              { account: ACCOUNTS.SALARIES_EXP, debit: totalNet, credit: 0 },
              { account: cashAccount, debit: 0, credit: totalNet },
            ],
          });

          const created = await tx.payrollRun.create({
            data: {
              companyId: ctx.companyId,
              periodMonth: b.periodMonth,
              status: "POSTED",
              totalGross,
              totalDeductions,
              totalNet,
              linesJson: JSON.stringify(details),
              journalEntryId: je.id,
              createdBy: ctx.actor,
            },
          });

          await recordAudit(tx, {
            companyId: ctx.companyId,
            userId: ctx.userId,
            actor: ctx.actor,
            actorRole: ctx.role,
            action: "POST_PAYROLL_RUN",
            entityType: "PayrollRun",
            entityId: created.id,
            after: { periodMonth: b.periodMonth, totalNet, employeeCount: activeEmps.length },
            ip: ctx.ip,
          });

          return created;
        });

        return NextResponse.json({ payrollRun: run, message: `تم ترحيل مسير رواتب ${b.periodMonth}` }, { status: 201 });
      }

      return NextResponse.json({ error: `إجراء موارد بشرية غير معروف: ${action}` }, { status: 400 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "خطأ موارد بشرية";
      const status = msg.startsWith("FISCAL_PERIOD_CLOSED") ? 409 : 400;
      return NextResponse.json({ error: msg }, { status });
    }
  });
}
