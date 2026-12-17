/**
 * وحدة تصدير التقارير — CSV (مع UTF-8 BOM للغة العربية في Excel)
 * و Excel SpreadsheetML (.xls) و HTML قابل للطباعة/التصدير كـPDF — بدون مكتبات خارجية إضافية.
 */

function csvEscape(val: unknown): string {
  const s = String(val ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildCsv(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  const bom = "\uFEFF";
  const lines = [
    headers.map(csvEscape).join(","),
    ...rows.map((r) => r.map(csvEscape).join(",")),
  ];
  return bom + lines.join("\r\n");
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * يبني ملف Excel XML 2003 (.xls) مدعوم رسميًا من Microsoft Excel و LibreOffice Calc
 * مع دعم RTL الكامل وتنسيق الأرقام والرؤوس.
 */
export function buildExcelXml(
  sheetName: string,
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>,
): string {
  const safeSheet = xmlEscape(sheetName.slice(0, 31));
  const headCells = headers
    .map((h) => `<Cell ss:StyleID="hdr"><Data ss:Type="String">${xmlEscape(h)}</Data></Cell>`)
    .join("");

  const bodyRows = rows
    .map((r) => {
      const cells = r
        .map((v) => {
          if (typeof v === "number" && Number.isFinite(v)) {
            return `<Cell><Data ss:Type="Number">${v}</Data></Cell>`;
          }
          return `<Cell><Data ss:Type="String">${xmlEscape(String(v ?? ""))}</Data></Cell>`;
        })
        .join("");
      return `<Row>${cells}</Row>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="hdr">
   <Font ss:Bold="1" ss:Color="#FFFFFF"/>
   <Interior ss:Color="#1E293B" ss:Pattern="Solid"/>
  </Style>
 </Styles>
 <Worksheet ss:Name="${safeSheet}" ss:RightToLeft="1">
  <Table>
   <Row>${headCells}</Row>
   ${bodyRows}
  </Table>
 </Worksheet>
</Workbook>`;
}
