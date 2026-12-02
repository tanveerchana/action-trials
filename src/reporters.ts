import type { Json, Report } from './types.js';

function display(value: Json | undefined): string {
  return value === undefined ? '—' : JSON.stringify(value);
}

export function renderText(report: Report): string {
  const lines = [report.name, ''];
  for (const result of report.results) {
    lines.push(`${result.status.toUpperCase().padEnd(5)}  ${result.name}`);
    for (const check of result.checks.filter((c) => !c.pass)) {
      lines.push(
        `       ${check.name}: expected ${display(check.expected)}, observed ${display(check.actual)}`,
      );
    }
    for (const error of result.errors) lines.push(`       ${error}`);
  }
  lines.push(
    '',
    `${report.summary.pass} passed · ${report.summary.fail} failed · ${report.summary.error} errors`,
  );
  return `${lines.join('\n')}\n`;
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

/** A standalone, script-free report. All scenario content is escaped as text. */
export function renderHtml(report: Report): string {
  const cards = report.results
    .map(
      (result) => `<article>
  <header><span class="status ${result.status}">${result.status.toUpperCase()}</span><h2>${escapeHtml(result.name)}</h2></header>
  <table><caption>Assertions</caption><thead><tr><th scope="col">Check</th><th scope="col">Expected</th><th scope="col">Observed</th><th scope="col">Result</th></tr></thead><tbody>${result.checks.map((c) => `<tr><th scope="row">${escapeHtml(c.name)}</th><td><code>${escapeHtml(display(c.expected))}</code></td><td><code>${escapeHtml(display(c.actual))}</code></td><td class="${c.pass ? 'pass' : 'fail'}">${c.pass ? 'PASS' : 'FAIL'}</td></tr>`).join('')}</tbody></table>
  ${result.errors.map((e) => `<p class="error">${escapeHtml(e)}</p>`).join('')}
  <details><summary>Execution trace · ${result.trace.length} events</summary><ol>${result.trace.map((e) => `<li><code>${escapeHtml([e.kind, e.tool, e.callId, e.outcome, e.faultId, e.approved === undefined ? '' : `approved=${e.approved}`].filter(Boolean).join(' · '))}</code></li>`).join('')}</ol></details>
</article>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${escapeHtml(report.name)} · Action Trials</title>
<style>
:root{color-scheme:light;--ink:#172d3d;--muted:#536571;--line:#d7dfdf;--paper:#f5f4ef;--green:#17634c;--red:#a62d31}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 system-ui,sans-serif}main{max-width:1080px;margin:0 auto;padding:56px 24px 80px}.brand{font-size:13px;letter-spacing:.13em;text-transform:uppercase;font-weight:700;color:var(--green)}h1{font-size:clamp(30px,5vw,48px);line-height:1.15;letter-spacing:-.035em;margin:18px 0}h2{font-size:19px;margin:0}.lede{max-width:740px;color:var(--muted)}.summary{display:flex;gap:24px;flex-wrap:wrap;padding:18px 0 30px;border-bottom:2px solid var(--ink);font-weight:650}.pass{color:var(--green)}.fail,.error{color:var(--red)}article{margin-top:28px;background:#fff;border:1px solid var(--line);border-radius:6px;padding:24px}article header{display:flex;gap:14px;align-items:baseline;flex-wrap:wrap;margin-bottom:18px}.status{font-size:12px;letter-spacing:.06em;font-weight:750}table{border-collapse:collapse;width:100%;font-size:14px}caption{text-align:left;font-weight:650;margin-bottom:8px}td,th{padding:10px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}thead{color:var(--muted)}tbody th{font-weight:500}code{font-family:ui-monospace,monospace;font-size:.88em;overflow-wrap:anywhere}summary{cursor:pointer;color:var(--muted);padding-top:18px}li{padding:3px 0}footer{margin-top:36px;color:var(--muted);font-size:13px}@media(max-width:600px){main{padding:28px 14px}article{padding:16px}table{font-size:12px}td,th{padding:8px 4px}}
</style></head><body><main><div class="brand">Action Trials / execution report</div><h1>${escapeHtml(report.name)}</h1><p class="lede">Assertions against observed application state. A passing trial covers only the declared checks, exercised calls and fixtures. Scripted demonstrations do not measure a model's reliability.</p><div class="summary"><span class="pass">${report.summary.pass} passed</span><span class="fail">${report.summary.fail} failed</span><span class="error">${report.summary.error} errors</span></div>${cards}<footer>Schema ${report.schemaVersion} · ${escapeHtml(report.runtime.node)} · ${escapeHtml(report.runtime.platform)}<br>Generated locally by Action Trials. No external assets, scripts or telemetry.</footer></main></body></html>\n`;
}
