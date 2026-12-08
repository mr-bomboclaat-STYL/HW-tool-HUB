/**
 * Table view renderer + sorting.
 */
import { periColour } from './package-view.js';

let _sortKey = 'pinNum';
let _sortAsc = true;

const SORT_NEUTRAL = '<path d="M7 15l5 5 5-5"/><path d="M7 9l5-5 5 5"/>';
const SORT_ASC     = '<path d="M7 9l5-5 5 5"/>';
const SORT_DESC    = '<path d="M7 15l5 5 5-5"/>';

export function renderTable(tbody, pins, onRowClick) {
  while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

  if (!pins.length) {
    const tr = document.createElement('tr');
    tr.className = 'table-empty-row';
    const td = document.createElement('td');
    td.setAttribute('colspan', '5');
    td.textContent = 'No pins match the filter.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  const sorted = sortPins(pins, _sortKey, _sortAsc);

  for (const pin of sorted) {
    const tr = document.createElement('tr');
    tr.dataset.pinNum = pin.pinNum;

    const colour = periColour(pin);

    // Pin #
    const tdPin = document.createElement('td');
    tdPin.className = 'cell-pin';
    tdPin.textContent = pin.pinNum || '—';
    tr.appendChild(tdPin);

    // Signal / Mux with colour chip
    const tdMux = document.createElement('td');
    tdMux.className = 'cell-mux';
    const dot = document.createElement('span');
    dot.className = 'chip-color';
    dot.style.background = colour;
    tdMux.appendChild(dot);
    tdMux.appendChild(document.createTextNode(pin.mux || '—'));
    tr.appendChild(tdMux);

    // Label
    const tdLabel = document.createElement('td');
    tdLabel.className = 'cell-label';
    tdLabel.textContent = pin.label || '';
    tr.appendChild(tdLabel);

    // Function Group
    const tdFunc = document.createElement('td');
    tdFunc.className = 'cell-func';
    tdFunc.textContent = pin.function || '';
    tr.appendChild(tdFunc);

    // Direction
    const tdDir = document.createElement('td');
    tdDir.textContent = pin.direction || '';
    tr.appendChild(tdDir);

    tr.addEventListener('click', () => onRowClick(pin, tr));
    tbody.appendChild(tr);
  }
}

function parsePinNum(v) {
  const m = String(v).match(/^([A-Za-z]*)(\d+)$/);
  if (m) return { prefix: m[1].toUpperCase(), num: parseInt(m[2], 10) };
  return null;
}

export function sortPins(pins, key, asc) {
  return [...pins].sort((a, b) => {
    let va = a[key] ?? '', vb = b[key] ?? '';
    if (key === 'pinNum') {
      const pa = parsePinNum(va), pb = parsePinNum(vb);
      if (pa && pb) {
        if (pa.prefix !== pb.prefix) return asc ? pa.prefix.localeCompare(pb.prefix) : pb.prefix.localeCompare(pa.prefix);
        return asc ? pa.num - pb.num : pb.num - pa.num;
      }
      const na = parseInt(va), nb = parseInt(vb);
      if (!isNaN(na) && !isNaN(nb)) return asc ? na - nb : nb - na;
    }
    va = String(va).toLowerCase(); vb = String(vb).toLowerCase();
    if (va < vb) return asc ? -1 : 1;
    if (va > vb) return asc ? 1 : -1;
    return 0;
  });
}

export function setupSortHeaders(thead, onSort) {
  for (const th of thead.querySelectorAll('th[data-sort]')) {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (_sortKey === key) _sortAsc = !_sortAsc;
      else { _sortKey = key; _sortAsc = true; }

      for (const h of thead.querySelectorAll('th[data-sort]')) {
        const icon = h.querySelector('.sort-icon');
        if (!icon) continue;
        if (h.dataset.sort === _sortKey) {
          icon.innerHTML = _sortAsc ? SORT_ASC : SORT_DESC;
          icon.style.opacity = '0.8';
        } else {
          icon.innerHTML = SORT_NEUTRAL;
          icon.style.opacity = '0.35';
        }
      }
      onSort(_sortKey, _sortAsc);
    });
  }
}

export function highlightRow(tbody, pin) {
  for (const tr of tbody.querySelectorAll('tr')) tr.classList.remove('selected');
  if (!pin) return;
  for (const tr of tbody.querySelectorAll('tr')) {
    if (tr.dataset.pinNum === pin.pinNum) { tr.classList.add('selected'); break; }
  }
}
