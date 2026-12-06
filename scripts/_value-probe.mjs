import fs from 'node:fs';

const p = JSON.parse(
  fs.readFileSync('out/generated/thai-rank.props.json', 'utf8'),
).project;
const vals = [0.1234567, 1797293.1234567, 1.23456789, 850, 0.00000012345];
p.rankings = p.rankings.slice(0, 5).map((row, i) => {
  const copy = {...row, value: vals[i]};
  delete copy.valueLabel;
  return copy;
});
p.displayColumns = {provinceTh: false, provinceEn: false, value: true, unit: false};
p.labelScale = 1;

const response = await fetch('http://localhost:3003/api/framing/preview', {
  method: 'POST',
  headers: {'content-type': 'application/json'},
  body: JSON.stringify(p),
});
if (!response.ok) {
  console.error('HTTP', response.status, (await response.text()).slice(0, 300));
  process.exit(1);
}
const data = await response.json();
console.log('labels:', data.labels?.length, 'countryLabels:', data.countryLabels?.length);
for (const label of (data.labels ?? []).slice(0, 5)) {
  console.log(
    String(label.provinceId).padEnd(8),
    'rank=' + label.rank,
    'value=' + JSON.stringify(label.text?.value ?? label.text?.name ?? null),
    'lines=' + JSON.stringify((label.lines ?? []).map((l) => l.value ?? l.text)),
  );
}
console.log('--- countryLabels（4分运镜全图预览）---');
for (const label of (data.countryLabels ?? []).slice(0, 5)) {
  console.log(String(label.provinceId).padEnd(8), 'value=' + JSON.stringify(label.text?.value ?? null));
}
