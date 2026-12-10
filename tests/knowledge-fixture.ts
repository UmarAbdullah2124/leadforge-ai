export function pricingPdf(lines: readonly [string,string], padding = 0) {
  const stream=(line:string,extra=0)=>{
    const text='BT /F1 12 Tf 72 700 Td ('+line.replace(/[()\\]/g,'\\$&')+') Tj ET\n'+(extra?'%'+'.'.repeat(extra)+'\n':'');
    return '<< /Length '+Buffer.byteLength(text)+' >>\nstream\n'+text+'endstream';
  };
  const page=(content:number)=>`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`;
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',page(5),stream(lines[0]),page(7),stream(lines[1],padding)];
  let pdf='%PDF-1.4\n';
  const offsets=['0000000000 65535 f '];
  for(const [index,object] of objects.entries()) {
    offsets.push(String(Buffer.byteLength(pdf)).padStart(10,'0')+' 00000 n ');
    pdf+=`${index+1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(pdf+`xref\n0 ${offsets.length}\n${offsets.join('\n')}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${Buffer.byteLength(pdf)}\n%%EOF\n`);
}
