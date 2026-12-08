import { splitTimestamp } from './dateTime';
import { BODY_AREA_LABELS, formatDuration, type Symptom } from './Symptom';
import { averageSeverity, symptomFrequencies } from './symptomAnalytics';

// Names and notes are typed by the user and end up inside HTML, so they must never be read as markup.
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export type ReportDetails = {
  profileName: string;
  periodLabel: string;
  timeZone: string;
  createdAt: string; // ISO timestamp
};

// The printable summary a family can take to a doctor. It lists what was recorded and draws no conclusions.
export function buildReportHtml(symptoms: Symptom[], details: ReportDetails): string {
  const when = (iso: string) => {
    const { date, time } = splitTimestamp(iso, details.timeZone);
    return `${date} ${time}`;
  };
  const row = (cells: (string | number)[], tag = 'td') =>
    `<tr>${cells.map((c) => `<${tag}>${escapeHtml(String(c))}</${tag}>`).join('')}</tr>`;

  const frequencies = symptomFrequencies(symptoms).map((f) => row([f.name, f.count, `${f.averageSeverity}/10`]));
  const entries = [...symptoms]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map((s) =>
      row([
        when(s.startedAt),
        s.name,
        `${s.severity}/10`,
        formatDuration(s.durationMinutes),
        s.bodyArea ? BODY_AREA_LABELS[s.bodyArea] : '-',
        s.notes ?? '',
      ]),
    );
  const average = averageSeverity(symptoms);

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  body { font-family: sans-serif; color: #111; padding: 24px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
  th, td { border: 1px solid #999; padding: 6px; text-align: left; font-size: 12px; vertical-align: top; }
</style>
</head>
<body>
<h1>Symptom diary: ${escapeHtml(details.profileName)}</h1>
<p>Period: ${escapeHtml(details.periodLabel)}. Created ${when(details.createdAt)}.</p>
<p>${symptoms.length} ${symptoms.length === 1 ? 'entry' : 'entries'}${average === null ? '' : `, average severity ${average}/10`}.</p>
<h2>How often</h2>
<table>${row(['Symptom', 'Times', 'Average severity'], 'th')}${frequencies.join('')}</table>
<h2>All entries</h2>
<table>${row(['When', 'Symptom', 'Severity', 'Duration', 'Area', 'Notes'], 'th')}${entries.join('')}</table>
<p>Recorded by the family in MediFamily. This is not a diagnosis.</p>
</body>
</html>`;
}
