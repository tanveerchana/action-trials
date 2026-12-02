import type { InspectionReport } from './types.js';

const at = (item: { file: string; line: number; column: number }) =>
  `${item.file}:${item.line}:${item.column}`;
const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );

export function renderInspectionText(report: InspectionReport): string {
  const lines = [
    'Action Trials / automatic inspection',
    '',
    `${report.files} source files · ${report.tools.length} tools · ${report.requests.length} SDK requests`,
    '',
  ];
  for (const finding of report.findings) {
    lines.push(
      `${finding.verification === 'sdk-reproduced' ? 'REPRODUCED' : 'REVIEW'}  ${at(finding)} · ${finding.tool}`,
      `  ${finding.message}`,
      `  Next: ${finding.next}`,
      '',
    );
  }
  for (const gap of report.gaps) lines.push(`COVERAGE  ${at(gap)} · ${gap.reason}`);
  for (const error of report.errors) lines.push(`ERROR  ${error.file} · ${error.message}`);
  lines.push(
    '',
    `${report.summary.reproduced} SDK mismatches reproduced · ${report.summary.sourceOnly} source findings need review · ${report.summary.errors} inspection errors`,
    'Inspection completion does not prove application correctness. No application modules, migrations, or test commands were run.',
  );
  return `${lines.join('\n')}\n`;
}

export function renderInspectionHtml(report: InspectionReport): string {
  const findings = report.findings
    .map(
      (finding) =>
        `<article><div class="label">${finding.verification === 'sdk-reproduced' ? 'SDK mismatch reproduced' : 'Source finding · review needed'}</div><h2>${escapeHtml(finding.tool)}</h2><code>${escapeHtml(at(finding))}</code><p>${escapeHtml(finding.message)}</p><p><strong>Next:</strong> ${escapeHtml(finding.next)}</p>${finding.sdkVersion ? `<p>Installed SDK: ${escapeHtml(finding.sdkVersion)}</p>` : ''}</article>`,
    )
    .join('');
  const tools = report.tools
    .map(
      (tool) =>
        `<tr><th scope="row">${escapeHtml(tool.name)}</th><td><code>${escapeHtml(at(tool))}</code></td><td>${tool.execute}</td></tr>`,
    )
    .join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Action Trials · automatic inspection</title><style>
*{box-sizing:border-box}body{margin:0;background:#f5f4ef;color:#172d3d;font:16px/1.6 system-ui,sans-serif}main{max-width:1000px;margin:auto;padding:48px 24px}h1{font-size:clamp(30px,5vw,46px);line-height:1.15;letter-spacing:-.03em}.label{color:#17634c;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.08em}.summary{border-block:1px solid #bac9c8;padding:16px 0;margin:24px 0}article{background:white;border:1px solid #d7dfdf;padding:24px;margin:20px 0;border-radius:6px}h2{font-size:20px}code{overflow-wrap:anywhere}table{border-collapse:collapse;width:100%}th,td{text-align:left;border-bottom:1px solid #d7dfdf;padding:10px}li{margin:12px 0}.note{color:#536571}
</style></head><body><main><div class="label">Action Trials / automatic inspection</div><h1>From source to a reproducible finding.</h1><p class="note">Automatic discovery and targeted SDK checks. No trial file or tool instrumentation required.</p><div class="summary">${report.files} source files · ${report.tools.length} tools · ${report.requests.length} SDK requests<br>${report.summary.reproduced} SDK mismatches reproduced · ${report.summary.sourceOnly} source findings need review · ${report.summary.errors} inspection errors</div>${findings || '<p>No SDK mismatches were reproduced within the supported checks.</p>'}<h2>Discovered tools</h2><table><thead><tr><th>Tool</th><th>Location</th><th>Handler</th></tr></thead><tbody>${tools}</tbody></table><h2>Coverage and next checks</h2><ul>${report.gaps.map((g) => `<li><code>${escapeHtml(at(g))}</code> · ${escapeHtml(g.reason)}</li>`).join('')}</ul>${report.errors.length ? `<h2>Inspection errors</h2><ul>${report.errors.map((e) => `<li>${escapeHtml(e.file)} · ${escapeHtml(e.message)}</li>`).join('')}</ul>` : ''}<p class="note">A reproduced SDK contract mismatch is not proof of a production incident. Application modules, migrations, and test commands were not run. Database invariants, approval policies, and retry correctness need runtime coverage.</p></main></body></html>\n`;
}
