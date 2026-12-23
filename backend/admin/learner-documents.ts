import PDFDocument from "pdfkit";
import { type Profile, date, money } from "@shared/lib/admin-learners";
import { DashboardError } from "./access";

export async function learnerDocument(p: Profile, kind: string, id: string) {
  const e = kind === "receipt" ? p.entries.find((x) => x.id === id && x.receipt) : undefined;
  const c = kind === "certificate" ? p.courses.find((x) => x.id === id && x.certificate) : undefined;
  if (!e && !c) throw new DashboardError(404, "Document unavailable.");
  const number = e?.receipt || c!.certificate!.id;
  const subject = (e ? "Payment receipt " : "Certificate of completion ") + number;
  const doc = new PDFDocument({
    size: "A4",
    layout: e ? "portrait" : "landscape",
    margin: 52,
    info: { Title: subject },
  });
  const content = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (b) => chunks.push(b));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const ink = "#15181d",
    accent = "#ee5b22";
  const line = (value: string, size = 13, colour = ink, bold = false) =>
    doc
      .fillColor(colour)
      .font(bold ? "Helvetica-Bold" : "Helvetica")
      .fontSize(size)
      .text(value, { align: c ? "center" : "left" })
      .moveDown(0.6);
  doc.rect(0, 0, doc.page.width, 10).fill(accent);
  line("thinkova", 23, accent, true);
  if (c) {
    doc.moveDown();
    line("CERTIFICATE OF COMPLETION", 17);
    line(p.name, 32, ink, true);
    line("has completed");
    line(c.name, 24, ink, true);
    line([c.info, c.batch, c.tutor].filter(Boolean).join(" · "));
    doc.moveDown();
    line("Issued " + date(c.certificate!.date, true) + " · " + number, 12, accent);
  }
  if (e) {
    line("Payment receipt", 25, ink, true);
    line(number + " · " + date(e.date, true));
    if (p.gstin) line("GSTIN " + p.gstin);
    doc.moveDown();
    line("Billed to " + (p.parent || "—"));
    line(p.name + " · " + p.id);
    line(e.course + " · " + e.batch, 16, ink, true);
    line(e.plan + " · " + (e.method || "Method unavailable"));
    const format = (x: number) => money(x).replace("₹", "INR ");
    if (e.tax != null) {
      line("Course fee  " + format(e.amount - e.tax));
      line("GST  " + format(e.tax));
    }
    line("Total paid  " + format(e.amount), 20, accent, true);
    if (e.refunded) line("Refunded  " + format(e.refunded));
    line("Payment ID  " + e.id);
    line("Reference  " + e.reference);
  }
  doc.end();
  return {
    subject,
    filename: kind + "-" + number.replace(/[^a-z0-9_-]/gi, "_") + ".pdf",
    content: await content,
  };
}
