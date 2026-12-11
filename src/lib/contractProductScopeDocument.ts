import type { CleanerScopeSnapshotV1 } from '@/lib/contractProductPolicy'
import { cleanerScopeEntries } from '@/lib/cleanerScopeSections'
import { getRoomTaskCadenceLabel } from '@/lib/roomTypeConfig'

const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!))

// Explicit allowlist: never serialize the product, client or quote record into this document.
export function renderContractProductScopeDocument(productCode: string, scope: CleanerScopeSnapshotV1, nonce: string) {
  const list = (values: string[]) => values.length ? `<ul>${values.map(value => `<li>${escape(value)}</li>`).join('')}</ul>` : ''
  const entries = cleanerScopeEntries(scope)
  const rooms = entries.map(entry => {
    if (entry.kind === 'section') return `<h2 class="scope-section-heading">${escape(entry.label)}</h2>`
    const { room } = entry
    return `<section><h2>${escape(room.label)}</h2><p class="muted">Quantity ${escape(room.quantity)} &middot; ${escape(room.size)} sqm each &middot; Floor ${escape(room.floor)}</p>${room.description ? `<p>${escape(room.description)}</p>` : ''}<table><thead><tr><th>Task</th><th>Frequency</th></tr></thead><tbody>${room.tasks.map(task => `<tr><td>${escape(typeof task === 'string' ? task : task.label)}</td><td>${escape(typeof task === 'string' ? 'Every clean' : getRoomTaskCadenceLabel(task.cadence))}</td></tr>`).join('')}</tbody></table>${room.selectedOptions?.length ? `<h3>Selected for this area</h3>${list(room.selectedOptions)}` : ''}</section>`
  }).join('')
  const headingStyles = entries.some(entry => entry.kind === 'section')
    ? '.scope-section-heading{border-left:4px solid #0f766e;background:#edf6f4;color:#0f5b55;margin:24px 0 6px;padding:8px 12px;overflow-wrap:anywhere;page-break-after:avoid}.scope-section-heading+section{margin-top:6px;break-before:avoid-page}\n'
    : ''
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Cleaner scope - ${escape(productCode)}</title><style>
body{font:15px/1.5 Arial,sans-serif;color:#172033;margin:0;background:#f5f7f8}main{max-width:850px;margin:24px auto;padding:32px;background:white}h1{color:#0f766e}h2{font-size:19px;margin-bottom:4px}h3{font-size:14px}.muted{color:#596579}section{border-top:1px solid #ccd5db;margin-top:24px;padding-top:12px}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:7px;border-bottom:1px solid #edf0f2}th:last-child,td:last-child{width:140px}tr{break-inside:avoid}h2,h3{break-after:avoid}.download,button{background:#0f766e;color:white;border:0;border-radius:6px;padding:12px;font-weight:bold;cursor:pointer;text-decoration:none;display:inline-block;margin-right:8px}.toolbar{padding-bottom:20px;border-bottom:1px solid #ddd}p,li{white-space:pre-wrap;overflow-wrap:anywhere}@media print{body{background:white}main{margin:0;padding:0;max-width:none}.toolbar{display:none}@page{margin:16mm}}
${headingStyles}</style></head><body><main><div class="toolbar"><a class="download" href="?format=pdf" download>Download PDF</a><button id="print">Print page</button><p>Download PDF creates a cleaner copy without the browser date, page title or URL. This page requires staff access; share the downloaded PDF rather than this link. If printing this page instead, turn off Headers and footers in the print settings.</p></div><header><strong>SECURE CLEANING AUS</strong><h1>Cleaner scope of works</h1><p>Product ${escape(productCode)}</p></header><p>${escape(scope.summary)}</p><p class="muted">${escape(scope.frequency.replaceAll('_', ' '))} &middot; ${escape(scope.timePreference.replaceAll('_', ' '))}<br>${escape(scope.floorArea)} sqm &middot; ${escape(scope.floors)} floors</p>${list(scope.selectedOptions ?? [])}${rooms}</main><script nonce="${escape(nonce)}">document.getElementById('print').addEventListener('click',function(){window.print()})</script></body></html>`
}
