
import { jsPDF } from "jspdf";
import html2canvas from "html2canvas";

export const exportToPdf = async (elementId: string, filename: string) => {
  const container = document.getElementById(elementId);
  if (!container) return;

  const pages = container.querySelectorAll('.pdf-page');
  
  const pdf = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });

  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();

  for (let i = 0; i < pages.length; i++) {
    const pageEl = pages[i] as HTMLElement;
    
    const canvas = await html2canvas(pageEl, {
      scale: 3,
      useCORS: true,
      logging: false,
      backgroundColor: "#ffffff",
      width: pageEl.offsetWidth,
      height: pageEl.offsetHeight
    });

    const imgData = canvas.toDataURL("image/png", 1.0);
    
    if (i > 0) {
      pdf.addPage();
    }

    pdf.addImage(imgData, "PNG", 0, 0, pageWidth, pageHeight, undefined, 'SLOW');
  }

  pdf.save(`${filename}.pdf`);
};

export const exportToImage = async (elementId: string, filename: string, format: 'png' | 'jpeg' = 'png') => {
  const container = document.getElementById(elementId);
  if (!container) return;

  // We capture only the first page for image export generally, or we could stitch them.
  // For simplicity and quality, we capture the container which might be long.
  const canvas = await html2canvas(container, {
    scale: 2,
    useCORS: true,
    backgroundColor: "#ffffff",
  });

  const imgData = canvas.toDataURL(`image/${format}`, 1.0);
  const link = document.createElement("a");
  link.href = imgData;
  link.download = `${filename}.${format}`;
  link.click();
};

export const exportToHtml = (elementId: string, filename: string) => {
  const element = document.getElementById(elementId);
  if (!element) return;

  const styles = Array.from(document.querySelectorAll('style, link[rel="stylesheet"]'))
    .map(style => style.outerHTML)
    .join('\n');

  const htmlContent = `
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>${filename} - Viewer</title>
      <script src="https://cdn.tailwindcss.com"></script>
      ${styles}
      <style>
        :root { --doc-bg: #f1f5f9; }
        body { background-color: var(--doc-bg); margin: 0; min-height: 100vh; font-family: 'Tajawal', sans-serif; }
        .viewer-container { display: flex; flex-direction: column; align-items: center; padding: 40px 0; gap: 20px; }
        .document-paper { 
          background: white; 
          width: 210mm; 
          height: auto;
          min-height: 297mm;
          box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.15); 
          border-radius: 4px;
          margin-bottom: 20px;
        }
        @media print {
          body { background: white !important; padding: 0 !important; }
          .viewer-container { padding: 0 !important; gap: 0 !important; }
          .document-paper { box-shadow: none !important; border-radius: 0 !important; margin: 0 !important; page-break-after: always; }
        }
      </style>
    </head>
    <body>
      <div class="viewer-container">
        ${element.innerHTML}
      </div>
    </body>
    </html>
  `;

  const blob = new Blob([htmlContent], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${filename}.html`;
  link.click();
  URL.revokeObjectURL(url);
};

export const exportToDoc = (elementId: string, filename: string) => {
  const element = document.getElementById(elementId);
  if (!element) return;

  const header = `
    <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
    <head><meta charset='utf-8'><style>table{width:100%;border-collapse:collapse;}th,td{border:1px solid #ddd;padding:8px;text-align:right;}</style></head>
    <body>
  `;
  const footer = "</body></html>";
  const sourceHTML = header + element.innerHTML + footer;
  
  const blob = new Blob([sourceHTML], { type: "application/msword" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${filename}.doc`;
  link.click();
  URL.revokeObjectURL(url);
};
