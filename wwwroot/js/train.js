// Shared by the team view and the host view: escaping, the locomotive, the points levels and
// the standings drawn as wagons.

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function teamOf(state, id) {
  return (state.teams || []).find(t => t.id === id);
}

// The small fir beside the title.
function firMark() {
  return `<svg class="fir" viewBox="0 0 18 20" aria-hidden="true">
    <path d="M9 1 4.5 7h2L3 12h2.5L1.5 17h15l-4-5H15l-3.5-5h2z" fill="#19323c"/>
    <rect x="7.8" y="17" width="2.4" height="3" fill="#8c5e58"/></svg>`;
}

// The engine, seen from the side and heading right. Flat shapes in the page's five colours.
// mode: 'idle' | 'moving' | 'braked'. label: what the plate on the boiler says (the points).
function trainSvg(mode, label) {
  const ink = '#19323c', wine = '#a93f55', coral = '#f2545b', cream = '#f3f7f0', brown = '#8c5e58';
  const RAIL = 196;          // top of the rail: every wheel stands on it
  const SPEED = 53;          // px per second the ground moves, so wheels of any size turn right

  // A spoked wheel standing on the rail. It turns about its own hub, at the pace its size gives.
  const wheel = (cx, r) => {
    const cy = RAIL - r;
    let spokes = '';
    for (let a = 0; a < 180; a += 45) {
      spokes += `<line x1="${cx - r + 4}" y1="${cy}" x2="${cx + r - 4}" y2="${cy}" transform="rotate(${a} ${cx} ${cy})" stroke="${ink}" stroke-width="${r > 20 ? 3 : 2.5}"/>`;
    }
    return `<g class="wheel" style="transform-origin:${cx}px ${cy}px;--t:${(2 * Math.PI * r / SPEED).toFixed(2)}s">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="${ink}"/>
      <circle cx="${cx}" cy="${cy}" r="${r - 5}" fill="${cream}"/>
      ${spokes}
      <circle cx="${cx}" cy="${cy}" r="${r > 20 ? 6 : 4.5}" fill="${ink}"/>
    </g>`;
  };

  const R = 26, D1 = 152, D2 = 212, DY = RAIL - R;   // the two driving wheels
  const turn = (2 * Math.PI * R / SPEED).toFixed(2);

  let sleepers = '';
  for (let x = -24; x < 424; x += 24) sleepers += `<rect x="${x}" y="${RAIL + 3}" width="12" height="5" fill="#c9b5b1"/>`;

  // Two swags of lights along the boiler, either side of the number plate.
  const swag = (x1, x2) => {
    const mid = (x1 + x2) / 2, pts = [0.22, 0.5, 0.78];
    const at = t => [x1 + (x2 - x1) * t, 90 + 2 * t * (1 - t) * 26];
    return `<path d="M${x1} 90 Q${mid} 116 ${x2} 90" fill="none" stroke="${cream}" stroke-width="1.2" opacity=".55"/>`
      + pts.map((t, i) => { const [x, y] = at(t); return `<circle cx="${x.toFixed(1)}" cy="${(y + 2).toFixed(1)}" r="3.4" fill="${i % 2 ? cream : coral}"/>`; }).join('');
  };

  return `
<svg class="train ${mode}" viewBox="0 0 400 212" role="img" aria-label="Ånglok">
  <g class="sleepers">${sleepers}</g>
  <rect x="0" y="${RAIL}" width="400" height="3" fill="${brown}"/>

  <g class="loco">
    <circle class="puff" cx="286" cy="34" r="10" fill="#d3dcd5"/>
    <circle class="puff" style="animation-delay:.6s" cx="286" cy="34" r="10" fill="#d3dcd5"/>
    <circle class="puff" style="animation-delay:1.2s" cx="286" cy="34" r="10" fill="#d3dcd5"/>

    <!-- chimney -->
    <path d="M277 82 L280 52 H292 L295 82Z" fill="${ink}"/>
    <rect x="274" y="43" width="24" height="11" rx="3" fill="${ink}"/>
    <rect x="279.5" y="61" width="13" height="5" fill="${coral}"/>

    <!-- domes -->
    <path d="M184 86a16 19 0 0 1 32 0z" fill="${coral}"/>
    <rect x="197" y="62" width="6" height="7" rx="2" fill="${ink}"/>
    <path d="M232 86a9 11 0 0 1 18 0z" fill="${wine}"/>

    <!-- boiler and smokebox -->
    <rect x="116" y="84" width="158" height="58" rx="6" fill="${ink}"/>
    <rect x="262" y="80" width="40" height="62" rx="6" fill="${wine}"/>
    <rect x="300" y="126" width="9" height="12" rx="2" fill="${ink}"/>
    <rect x="298" y="90" width="12" height="15" rx="3" fill="${cream}" stroke="${ink}" stroke-width="2.5"/>
    ${swag(124, 180)}${swag(230, 262)}

    <!-- wreath -->
    <circle cx="282" cy="113" r="11" fill="none" stroke="${cream}" stroke-width="5.5"/>
    <path d="M282 124l-8 -5v10zM282 124l8 -5v10z" fill="${coral}"/>
    <circle cx="282" cy="124" r="2.5" fill="${coral}"/>

    <!-- cab -->
    <rect x="60" y="56" width="64" height="88" rx="4" fill="${coral}"/>
    <rect x="60" y="120" width="64" height="6" fill="${wine}"/>
    <rect x="73" y="70" width="38" height="32" rx="4" fill="${cream}" stroke="${ink}" stroke-width="3"/>
    <rect x="50" y="46" width="84" height="12" rx="5" fill="${ink}"/>

    <!-- number plate -->
    <circle cx="205" cy="114" r="22" fill="${cream}"/>
    <circle cx="205" cy="114" r="22" fill="none" stroke="${coral}" stroke-width="3"/>
    ${label === '' || label == null
      ? `<path d="M205 103v22M195.5 108.5l19 11M195.5 119.5l19 -11" stroke="${wine}" stroke-width="3" stroke-linecap="round"/>`
      : `<text x="205" y="123" text-anchor="middle" font-size="25" font-weight="700" fill="${ink}" font-family="Outfit,system-ui,sans-serif">${esc(label)}</text>`}

    <!-- frame, cylinder, cowcatcher -->
    <rect x="54" y="140" width="258" height="8" rx="2" fill="${ink}"/>
    <rect x="70" y="148" width="226" height="9" fill="${ink}"/>
    <path d="M304 148 L342 ${RAIL} H304Z" fill="${wine}"/>
    <path d="M304 164L329 ${RAIL}M304 180L316.5 ${RAIL}" stroke="${cream}" stroke-width="2"/>

    ${wheel(92, 18)}${wheel(D1, R)}${wheel(D2, R)}${wheel(282, 14)}

    <rect x="246" y="160" width="30" height="17" rx="4" fill="${wine}"/>
    <rect x="234" y="166" width="14" height="4" fill="${ink}"/>

    <!-- The coupling rod: it rides a circle around the first driver's hub and is turned back
         by the same angle, so it stays level while its pins go round with the wheels. -->
    <g class="rod-orbit" style="transform-origin:${D1}px ${DY}px;--t:${turn}s">
      <g class="rod" style="transform-origin:${D1}px ${DY + 13}px;--t:${turn}s">
        <rect x="${D1 - 6}" y="${DY + 9.5}" width="${D2 - D1 + 12}" height="7" rx="3.5" fill="${coral}"/>
        <circle cx="${D1}" cy="${DY + 13}" r="2.5" fill="${ink}"/>
        <circle cx="${D2}" cy="${DY + 13}" r="2.5" fill="${ink}"/>
      </g>
    </g>
  </g>

  <g class="sparks">
    ${[D1, D2].map(x => `<path d="M${x - 8} ${RAIL - 3}l-13 -9M${x - 10} ${RAIL + 1}l-16 -2M${x - 5} ${RAIL - 7}l-8 -12" stroke="${coral}" stroke-width="3" stroke-linecap="round"/>`).join('')}
  </g>
</svg>`;
}

function levelChips(state) {
  const levels = state.levels || [];
  const at = state.clueIndex ?? -1;
  return `<div class="levels">${levels.map((p, i) =>
    `<span class="${i < at ? 'passed' : i === at ? 'now' : ''}">${p}</span>`).join('')}</div>`;
}

// plain: before the game starts there is nothing to rank, so only the names are shown.
function wagons(state, plain) {
  const sorted = [...(state.teams || [])].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'sv'));
  let rank = 0, last = null;
  return `<div class="wagons">${sorted.map((t, i) => {
    if (t.score !== last) { rank = i + 1; last = t.score; }
    return `<div class="wagon ${t.id === state.me ? 'me' : ''}" style="--wagon:${esc(t.color)}">
      ${plain ? '' : `<span class="rank">${rank}</span>`}<span class="dot" style="background:${esc(t.color)}"></span><span class="name">${esc(t.name)}</span>${plain ? '' : `<span class="score">${t.score} p</span>`}
    </div>`;
  }).join('')}</div>`;
}

const mark = ok => `<span class="mark ${ok ? 'ok' : 'no'}">${ok ? 'Rätt' : 'Fel'}</span>`;

// A question's picture: a file in content/images (served as /media/…) or a full address.
function imageUrl(name) {
  return /^(https?:)?\/\//.test(name) || name.startsWith('/') ? name : '/media/' + encodeURIComponent(name);
}

// blur: the picture starts blurred and sharpens while the question is open.
function questionImage(q, blur) {
  if (!q.image) return '';
  return `<div class="qimg"><img class="${blur && q.reveal === 'blur' ? 'blur' : ''}" src="${esc(imageUrl(q.image))}" alt=""></div>`;
}

// A tap on a question picture shows it over the whole screen; a tap anywhere closes it again.
document.addEventListener('click', e => {
  const open = document.querySelector('.lightbox');
  if (open) { open.remove(); return; }
  const img = e.target.closest && e.target.closest('.qimg img');
  if (!img) return;
  const box = document.createElement('div');
  box.className = 'lightbox';
  const big = document.createElement('img');
  big.src = img.src;
  big.alt = '';
  box.appendChild(big);
  document.body.appendChild(box);
});
