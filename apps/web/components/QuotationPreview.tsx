
import React, { useState } from 'react';
import type { Quotation, TemplateType, QuoteItem, FontType } from '../types';

interface QuotationPreviewProps {
  quote: Quotation;
  id: string;
  onUpdate?: (updates: Partial<Quotation>) => void;
}

const QuotationPreview: React.FC<QuotationPreviewProps> = ({ quote, id, onUpdate }) => {
  const { templateId = 'professional', fontFamily = 'tajawal', documentLanguage = 'ar', labels = {} } = quote;
  const isRtl = documentLanguage === 'ar';

  const fontClass = `font-${fontFamily}`;
  const textAlign = isRtl ? 'text-right' : 'text-left';

  const handleUpdate = (updates: Partial<Quotation>) => {
    if (onUpdate) onUpdate(updates);
  };

  const handleLabelEdit = (key: string, value: string) => {
    handleUpdate({ labels: { ...labels, [key]: value } });
  };

  const handleItemEdit = (itemId: string, field: keyof QuoteItem, value: any) => {
    const newItems = quote.items.map(item => {
      if (item.id === itemId) {
        const updated = { ...item, [field]: value };
        if (field === 'quantity' || field === 'unitPrice') {
          updated.total = (updated.quantity || 0) * (updated.unitPrice || 0);
        }
        return updated;
      }
      return item;
    });
    handleUpdate({ items: newItems });
  };

  // Professional Template Styles
  const getStyle = (tid: TemplateType) => {
    const s: Record<string, { bg: string, accent: string, text: string, tableHead: string, tableCell?: string, pageBorder?: string, badge?: string, cardBg?: string, cornerRadius?: string, tableStriped?: boolean }> = {
      professional: { 
        bg: 'bg-white', 
        accent: 'border-indigo-900', 
        text: 'text-slate-900', 
        tableHead: 'bg-indigo-900 text-white font-bold',
        pageBorder: 'border-t-[12px] border-indigo-900 shadow-2xl',
        badge: 'bg-indigo-50 text-indigo-900 border border-indigo-100',
        cardBg: 'bg-slate-50 border-slate-200',
        cornerRadius: 'rounded-none'
      },
      office2010: { 
        bg: 'bg-white', 
        accent: 'border-[#4f81bd]', 
        text: 'text-[#333333]', 
        tableHead: 'bg-[#4f81bd] text-white font-bold border border-[#385d8a]',
        tableCell: 'border border-[#95b3d7]',
        pageBorder: 'border border-gray-300',
        badge: 'bg-[#dbe5f1] border border-[#95b3d7] text-[#1f497d]',
        cardBg: 'bg-[#f2f2f2] border border-[#bfbfbf]',
        cornerRadius: 'rounded-none',
        tableStriped: true
      },
      formal: { 
        bg: 'bg-white', 
        accent: 'border-black', 
        text: 'text-black', 
        tableHead: 'bg-black text-white font-black uppercase tracking-widest',
        pageBorder: 'border-[6px] border-black',
        badge: 'bg-gray-50 border-2 border-black text-black font-bold',
        cardBg: 'bg-white border-2 border-black',
        cornerRadius: 'rounded-none'
      },
      silk_gradient: { 
        bg: 'bg-gradient-to-br from-[#f5f3ff] to-white', 
        accent: 'border-transparent', 
        text: 'text-indigo-950', 
        tableHead: 'bg-gradient-to-r from-indigo-500 via-purple-500 to-indigo-600 text-white rounded-2xl shadow-lg',
        pageBorder: 'rounded-[3rem] shadow-[0_40px_80px_-15px_rgba(79,70,229,0.1)] border border-white',
        badge: 'bg-white/60 backdrop-blur text-indigo-900 rounded-3xl shadow-sm border border-indigo-50',
        cardBg: 'bg-white rounded-[2.5rem] border border-indigo-50 shadow-sm',
        cornerRadius: 'rounded-[2rem]'
      },
      aura_gradient: { 
        bg: 'bg-gradient-to-br from-[#fff7ed] to-white', 
        accent: 'border-transparent', 
        text: 'text-orange-950', 
        tableHead: 'bg-gradient-to-r from-orange-500 via-rose-500 to-amber-500 text-white rounded-2xl shadow-lg',
        pageBorder: 'rounded-[3.5rem] shadow-[0_40px_80px_-15px_rgba(249,115,22,0.1)] border border-orange-50',
        badge: 'bg-white/60 backdrop-blur text-orange-900 rounded-3xl shadow-sm border border-orange-50',
        cardBg: 'bg-white rounded-[2.5rem] border border-orange-50 shadow-sm',
        cornerRadius: 'rounded-[2rem]'
      }
    };
    return s[tid] ?? s.professional!;
  };

  const style = getStyle(templateId);

  const ITEMS_FIRST_PAGE = 8;
  const ITEMS_LATER_PAGES = 14;
  // Rendering every page as live DOM freezes the tab on large quotes (1000
  // items ~= 70 A4 pages). Past this threshold we window the preview to a few
  // pages and expose an explicit "render all" mode for print/capture.
  const MAX_LIVE_PAGES = 8;
  const chunkItems = () => {
    if (quote.items.length === 0) return [[]];
    const pages = [quote.items.slice(0, ITEMS_FIRST_PAGE)];
    for (let i = ITEMS_FIRST_PAGE; i < quote.items.length; i += ITEMS_LATER_PAGES) {
      pages.push(quote.items.slice(i, i + ITEMS_LATER_PAGES));
    }
    return pages;
  };

  const allPages = chunkItems();
  const [pageIndex, setPageIndex] = useState(0);
  const [renderAll, setRenderAll] = useState(false);
  const windowed = allPages.length > MAX_LIVE_PAGES && !renderAll;
  // Keep the current page valid when the document shrinks.
  const safeIndex = Math.min(pageIndex, allPages.length - 1);
  const pages = windowed
    ? allPages.map((items, i) => ({ items, i })).filter(({ i }) => Math.abs(i - safeIndex) <= 1)
    : allPages.map((items, i) => ({ items, i }));
  const LogoSection = () => quote.company.logo ? (
    <img src={quote.company.logo} alt="Logo" className="h-16 w-auto object-contain max-w-[200px]" />
  ) : null;

  const Editable = ({ val, onSave, className = "", placeholder = "..." }: any) => (
    <span
      contentEditable
      suppressContentEditableWarning
      className={`inline-block min-w-[1ch] outline-none transition-all hover:bg-black/5 focus:bg-indigo-50 px-1 rounded ${className}`}
      onBlur={(e) => onSave(e.currentTarget.innerText)}
    >
      {val || placeholder}
    </span>
  );

  return (
    <div id={id} className={`flex flex-col gap-10 no-print ${fontClass} ${style.bg}`} dir={isRtl ? 'rtl' : 'ltr'}>
      {windowed && (
        <div className="no-print sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 bg-slate-900/95 text-white px-6 py-4 rounded-3xl shadow-xl">
          <span className="text-xs font-black tracking-wide">
            {isRtl
              ? `المعاينة معطّلة جزئياً: ${allPages.length} صفحة — تُعرض الصفحة ${safeIndex + 1}`
              : `Windowed preview: ${allPages.length} pages — showing page ${safeIndex + 1}`}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPageIndex(Math.max(0, safeIndex - 1))}
              disabled={safeIndex === 0}
              className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-30 text-xs font-black"
            >{isRtl ? 'السابق' : 'Prev'}</button>
            <button
              type="button"
              onClick={() => setPageIndex(Math.min(allPages.length - 1, safeIndex + 1))}
              disabled={safeIndex >= allPages.length - 1}
              className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-30 text-xs font-black"
            >{isRtl ? 'التالي' : 'Next'}</button>
            <button
              type="button"
              onClick={() => setRenderAll(true)}
              className="px-4 py-2 rounded-xl bg-amber-500 text-slate-900 hover:bg-amber-400 text-xs font-black"
            >{isRtl ? 'اعرض كل الصفحات' : 'Render all'}</button>
          </div>
        </div>
      )}
      {pages.map(({ items, i: pageIdx }) => (
        <div key={pageIdx} className={`pdf-page ${style.bg} ${style.pageBorder} p-14 shadow-2xl relative overflow-hidden`} style={{ width: '210mm', height: '297mm' }}>
          
          {/* Header */}
          {pageIdx === 0 && (
            <div className={`flex justify-between items-start border-b-2 ${style.accent} pb-8 mb-10`}>
              <div className={style.text}>
                <h1 className="text-4xl font-black mb-3 leading-tight tracking-tight">
                  <Editable val={quote.title} onSave={(v: string) => handleUpdate({ title: v })} />
                </h1>
                <div className="flex items-center gap-2 opacity-70 text-sm font-bold tracking-tight">
                  <Editable val={labels.quoteNumber || (isRtl ? "رقم العرض:" : "Quotation No:")} onSave={(v: string) => handleLabelEdit('quoteNumber', v)} />
                  <Editable val={quote.serialNumber} onSave={(v: string) => handleUpdate({ serialNumber: v })} className="bg-black/5 px-2 py-0.5 rounded" />
                </div>
              </div>
              <div className={`${isRtl ? 'text-left' : 'text-right'} flex flex-col items-end`}>
                <LogoSection />
                <div className="mt-4">
                  <h2 className={`text-xl font-bold ${style.text}`}>
                    <Editable val={quote.company.name} onSave={(v: string) => handleUpdate({ company: { ...quote.company, name: v } })} />
                  </h2>
                  <p className={`opacity-60 text-xs mt-1 font-medium ${style.text}`}>
                    <Editable val={quote.company.address} onSave={(v: string) => handleUpdate({ company: { ...quote.company, address: v } })} />
                  </p>
                </div>
              </div>
            </div>
          )}
          
          {/* Parties Section */}
          {pageIdx === 0 && (
            <div className="grid grid-cols-2 gap-12 mb-10 text-sm">
              <div className="space-y-3">
                <h3 className={`font-black uppercase text-[10px] tracking-widest border-b-2 pb-1 ${style.accent} inline-block ${style.text}`}>
                  <Editable val={labels.from || (isRtl ? "مُرسل من:" : "Sender:")} onSave={(v: string) => handleLabelEdit('from', v)} />
                </h3>
                <div className={style.text}>
                  <p className="font-bold text-base">{quote.company.name}</p>
                  <p className="opacity-70 mt-1">
                    <Editable val={quote.company.phone} onSave={(v: string) => handleUpdate({ company: { ...quote.company, phone: v } })} />
                  </p>
                </div>
              </div>
              <div className="space-y-3">
                <h3 className={`font-black uppercase text-[10px] tracking-widest border-b-2 pb-1 ${style.accent} inline-block ${style.text}`}>
                  <Editable val={labels.to || (isRtl ? "إلى العميل:" : "Recipient:")} onSave={(v: string) => handleLabelEdit('to', v)} />
                </h3>
                <div className={style.text}>
                  <p className="font-bold text-base">
                    <Editable val={quote.client.name} onSave={(v: string) => handleUpdate({ client: { ...quote.client, name: v } })} placeholder={isRtl ? "اسم العميل" : "Recipient Name"} />
                  </p>
                  <p className="opacity-70 mt-1">
                    <Editable val={quote.client.address} onSave={(v: string) => handleUpdate({ client: { ...quote.client, address: v } })} placeholder={isRtl ? "العنوان" : "Billing Address"} />
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Dates Bar */}
          {pageIdx === 0 && (
            <div className={`${style.badge} p-6 ${style.cornerRadius} flex justify-around mb-10 shadow-sm transition-all duration-500`}>
              <div className="text-center">
                <p className="text-[10px] opacity-60 font-black uppercase mb-1">
                  <Editable val={labels.dateLabel || (isRtl ? "تاريخ الإصدار" : "Date")} onSave={(v: string) => handleLabelEdit('dateLabel', v)} />
                </p>
                <p className="font-black text-sm"><Editable val={quote.date} onSave={(v: string) => handleUpdate({ date: v })} /></p>
              </div>
              <div className="text-center border-x border-current border-opacity-10 px-8">
                <p className="text-[10px] opacity-60 font-black uppercase mb-1">
                  <Editable val={labels.expiryLabel || (isRtl ? "صالح لغاية" : "Expiry")} onSave={(v: string) => handleLabelEdit('expiryLabel', v)} />
                </p>
                <p className="font-black text-sm"><Editable val={quote.expiryDate} onSave={(v: string) => handleUpdate({ expiryDate: v })} /></p>
              </div>
              <div className="text-center">
                <p className="text-[10px] opacity-60 font-black uppercase mb-1">
                  <Editable val={labels.currencyLabel || (isRtl ? "العملة" : "Currency")} onSave={(v: string) => handleLabelEdit('currencyLabel', v)} />
                </p>
                <p className="font-black text-sm"><Editable val={quote.currency} onSave={(v: string) => handleUpdate({ currency: v })} /></p>
              </div>
            </div>
          )}

          {/* Table */}
          <div className="flex-grow">
            <table className="w-full border-collapse">
              <thead>
                <tr className={`${style.tableHead} text-[11px] uppercase`}>
                  <th className={`py-4 px-6 ${textAlign} ${style.tableCell || ''} ${templateId.includes('gradient') ? 'rounded-s-2xl' : ''}`}>
                    <Editable val={labels.descLabel || (isRtl ? "وصف البند" : "Description")} onSave={(v: string) => handleLabelEdit('descLabel', v)} />
                  </th>
                  <th className={`py-4 px-4 text-center ${style.tableCell || ''}`}>
                    <Editable val={labels.qtyLabel || (isRtl ? "الكمية" : "Qty")} onSave={(v: string) => handleLabelEdit('qtyLabel', v)} />
                  </th>
                  <th className={`py-4 px-4 text-center ${style.tableCell || ''}`}>
                    <Editable val={labels.uomLabel || (isRtl ? "الوحدة" : "Unit")} onSave={(v: string) => handleLabelEdit('uomLabel', v)} />
                  </th>
                  <th className={`py-4 px-4 text-center ${style.tableCell || ''}`}>
                    <Editable val={labels.priceLabel || (isRtl ? "السعر" : "Price")} onSave={(v: string) => handleLabelEdit('priceLabel', v)} />
                  </th>
                  <th className={`py-4 px-6 text-center ${style.tableCell || ''} ${templateId.includes('gradient') ? 'rounded-e-2xl' : ''}`}>
                    <Editable val={labels.totalLabel || (isRtl ? "الإجمالي" : "Total")} onSave={(v: string) => handleLabelEdit('totalLabel', v)} />
                  </th>
                </tr>
              </thead>
              <tbody className={`text-sm ${style.text}`}>
                {items.map((item, idx) => (
                  <tr key={item.id} className={`
                    ${templateId !== 'office2010' ? 'border-b border-current border-opacity-10' : ''} 
                    ${style.tableStriped && idx % 2 !== 0 ? 'bg-[#dbe5f1]/50' : ''}
                    hover:bg-black/5 transition-colors
                  `}>
                    <td className={`py-5 px-6 ${textAlign} ${style.tableCell || ''}`}>
                      <div className="font-bold"><Editable val={item.description} onSave={(v: string) => handleItemEdit(item.id, 'description', v)} /></div>
                      {item.itemNote && <div className="text-[10px] opacity-60 mt-1 italic"><Editable val={item.itemNote} onSave={(v: string) => handleItemEdit(item.id, 'itemNote', v)} /></div>}
                    </td>
                    <td className={`py-5 px-4 text-center ${style.tableCell || ''}`}>
                      <Editable val={item.quantity.toString()} onSave={(v: string) => handleItemEdit(item.id, 'quantity', Number(v) || 0)} />
                    </td>
                    <td className={`py-5 px-4 text-center opacity-70 font-bold ${style.tableCell || ''}`}>
                      <Editable val={item.uom} onSave={(v: string) => handleItemEdit(item.id, 'uom', v)} />
                    </td>
                    <td className={`py-5 px-4 text-center ${style.tableCell || ''}`}>
                      <Editable val={item.unitPrice.toLocaleString()} onSave={(v: string) => handleItemEdit(item.id, 'unitPrice', Number(v.replace(/,/g, '')) || 0)} />
                    </td>
                    <td className={`py-5 px-6 text-center font-black ${style.tableCell || ''}`}>{item.total.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Footer Card */}
          {pageIdx === allPages.length - 1 && (
            <div className="mt-12">
              <div className="flex justify-end mb-10">
                <div className={`w-80 space-y-3 p-8 ${style.cornerRadius} ${style.cardBg} shadow-sm border`}>
                  <div className="flex justify-between items-center opacity-60 text-sm font-bold">
                    <span><Editable val={labels.subtotalLabel || (isRtl ? "المجموع:" : "Subtotal:")} onSave={(v: string) => handleLabelEdit('subtotalLabel', v)} /></span>
                    <span>{quote.subtotal.toLocaleString()} {quote.currency}</span>
                  </div>
                  <div className="flex justify-between items-center opacity-60 text-sm font-bold">
                    <span><Editable val={labels.taxLabel || (isRtl ? "الضريبة" : "VAT")} onSave={(v: string) => handleLabelEdit('taxLabel', v)} /> ({quote.taxRate}%):</span>
                    <span>{quote.taxAmount.toLocaleString()} {quote.currency}</span>
                  </div>
                  <div className={`flex justify-between items-center border-t-2 ${style.accent} pt-5 mt-3`}>
                    <span className="text-lg font-black tracking-tighter uppercase"><Editable val={labels.grandTotalLabel || (isRtl ? "الإجمالي الكلي:" : "Total Amount:")} onSave={(v: string) => handleLabelEdit('grandTotalLabel', v)} /></span>
                    <span className="text-2xl font-black leading-none">{quote.totalAmount.toLocaleString()} {quote.currency}</span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-8 text-sm">
                <div className={`p-8 ${style.cornerRadius} border-2 ${style.cardBg}`}>
                  <h4 className={`text-[11px] font-black opacity-50 mb-3 uppercase tracking-wider ${style.text}`}>
                    <Editable val={labels.termsLabel || (isRtl ? "شروط الدفع:" : "Terms & Conditions:")} onSave={(v: string) => handleLabelEdit('termsLabel', v)} />
                  </h4>
                  <p className="whitespace-pre-wrap leading-relaxed opacity-80 font-bold"><Editable val={quote.paymentTerms} onSave={(v: string) => handleUpdate({ paymentTerms: v })} /></p>
                </div>
                <div className={`p-8 ${style.cornerRadius} border-2 ${style.cardBg}`}>
                  <h4 className={`text-[11px] font-black opacity-50 mb-3 uppercase tracking-wider ${style.text}`}>
                    <Editable val={labels.notesLabel || (isRtl ? "ملاحظات إضافية:" : "General Notes:")} onSave={(v: string) => handleLabelEdit('notesLabel', v)} />
                  </h4>
                  <p className="whitespace-pre-wrap leading-relaxed opacity-80 font-bold"><Editable val={quote.notes} onSave={(v: string) => handleUpdate({ notes: v })} /></p>
                </div>
              </div>

              {quote.showSignature && (
                <div className={`mt-16 pt-12 border-t-2 border-dashed border-current border-opacity-10 flex ${isRtl ? 'justify-start' : 'justify-end'} ${style.text}`}>
                  <div className="w-64 text-center">
                    <p className="text-[11px] font-black opacity-50 mb-16 uppercase tracking-[0.2em]">
                      <Editable val={quote.signatureLabel || (isRtl ? "توقيع المؤسسة والختم:" : "Authorized Stamp/Signature:")} onSave={(v: string) => handleUpdate({ signatureLabel: v })} />
                    </p>
                    <div className="border-b-4 border-current border-opacity-50 w-full"></div>
                  </div>
                </div>
              )}
            </div>
          )}
          
          {/* Constant Pagination Footer */}
          <div className="absolute bottom-12 left-14 right-14 flex justify-between items-center text-[10px] font-black opacity-30 border-t pt-6">
            <span className="uppercase tracking-widest">{quote.company.name} | {quote.company.phone}</span>
            <span className="bg-slate-100 px-4 py-1.5 rounded-full text-slate-900">{(isRtl ? "صفحة " : "PAGE ") + (pageIdx + 1) + " / " + allPages.length}</span>
          </div>
        </div>
      ))}
    </div>
  );
};

export default QuotationPreview;
