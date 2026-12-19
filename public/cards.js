// Crisp, authentic UNO Card DOM + SVG renderer (face-up, card-back, and 3D flip cards)

function getCornerLabel(value) {
  switch (value) {
    case 'skip':
      return '⊘';
    case 'reverse':
      return '⇄';
    case 'draw2':
      return '+2';
    case 'wild':
      return 'W';
    case 'wild4':
      return '+4';
    default:
      return value;
  }
}

function getCenterMarkup(card) {
  const { value } = card;

  if (value === 'skip') {
    return `
      <svg class="uno-emblem-svg" viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="32" fill="none" stroke="currentColor" stroke-width="13"/>
        <line x1="27" y1="27" x2="73" y2="73" stroke="currentColor" stroke-width="13" stroke-linecap="round"/>
      </svg>
    `;
  }

  if (value === 'reverse') {
    return `
      <svg class="uno-emblem-svg" viewBox="0 0 100 100" aria-hidden="true">
        <path d="M24 44 C26 26, 44 18, 63 22 L57 12 L79 25 L60 40 L63 31 C49 28, 38 33, 35 45 Z" fill="currentColor"/>
        <path d="M76 56 C74 74, 56 82, 37 78 L43 88 L21 75 L40 60 L37 69 C51 72, 62 67, 65 55 Z" fill="currentColor"/>
      </svg>
    `;
  }

  if (value === 'draw2') {
    return `
      <svg class="uno-emblem-svg uno-emblem-cards" viewBox="0 0 110 110" aria-hidden="true">
        <g transform="translate(8, 12)">
          <rect x="14" y="24" width="44" height="62" rx="7" fill="currentColor" stroke="#fff" stroke-width="5" transform="rotate(-12 36 55)"/>
          <rect x="38" y="8" width="44" height="62" rx="7" fill="currentColor" stroke="#fff" stroke-width="5" transform="rotate(10 60 39)"/>
        </g>
      </svg>
    `;
  }

  if (value === 'wild') {
    return `
      <svg class="uno-emblem-svg uno-emblem-wild" viewBox="0 0 100 100" aria-hidden="true">
        <g transform="rotate(-24 50 50)">
          <clipPath id="wildClip_${card.id || 'w'}">
            <ellipse cx="50" cy="50" rx="34" ry="44"/>
          </clipPath>
          <g clip-path="url(#wildClip_${card.id || 'w'})">
            <rect x="10" y="0" width="40" height="50" fill="#e52521"/>
            <rect x="50" y="0" width="45" height="50" fill="#0956bf"/>
            <rect x="10" y="50" width="40" height="55" fill="#f5c400"/>
            <rect x="50" y="50" width="45" height="55" fill="#2ea42f"/>
          </g>
          <ellipse cx="50" cy="50" rx="34" ry="44" fill="none" stroke="#ffffff" stroke-width="4.5"/>
        </g>
      </svg>
    `;
  }

  if (value === 'wild4') {
    return `
      <svg class="uno-emblem-svg uno-emblem-wild4" viewBox="0 0 120 120" aria-hidden="true">
        <rect x="16" y="42" width="36" height="54" rx="6" fill="#e52521" stroke="#fff" stroke-width="4.5" transform="rotate(-18 34 69)"/>
        <rect x="34" y="22" width="36" height="54" rx="6" fill="#0956bf" stroke="#fff" stroke-width="4.5" transform="rotate(-6 52 49)"/>
        <rect x="50" y="34" width="36" height="54" rx="6" fill="#f5c400" stroke="#fff" stroke-width="4.5" transform="rotate(7 68 61)"/>
        <rect x="66" y="16" width="36" height="54" rx="6" fill="#2ea42f" stroke="#fff" stroke-width="4.5" transform="rotate(18 84 43)"/>
      </svg>
    `;
  }

  const needsUnderline = value === '6' || value === '9';
  return `<span class="uno-num ${needsUnderline ? 'underline-num' : ''}">${value}</span>`;
}

export function createCardElement(card, options = {}) {
  const el = document.createElement(options.asButton ? 'button' : 'div');
  if (options.asButton) el.type = 'button';

  const colorClass = `uno-color-${card.color}`;
  const sizeClass = options.size ? `uno-size-${options.size}` : '';
  el.className = `uno-card ${colorClass} ${sizeClass} ${options.extraClass || ''}`.trim();
  if (card.id) el.dataset.cardId = card.id;
  el.dataset.color = card.color;
  el.dataset.value = card.value;

  const corner = getCornerLabel(card.value);
  const needsCornerUnderline = card.value === '6' || card.value === '9';
  const cornerCls = needsCornerUnderline ? 'underline-num' : '';

  el.innerHTML = `
    <div class="uno-card-inner">
      <div class="uno-card-oval"></div>
      <div class="uno-card-gloss"></div>
      <span class="uno-corner uno-corner-tl ${cornerCls}">${corner}</span>
      <div class="uno-center-emblem">${getCenterMarkup(card)}</div>
      <span class="uno-corner uno-corner-br ${cornerCls}">${corner}</span>
    </div>
  `;

  if (options.ariaLabel) {
    el.setAttribute('aria-label', options.ariaLabel);
  } else {
    el.setAttribute('aria-label', `${card.color} ${card.value}`);
  }

  return el;
}

export function createCardBackElement(options = {}) {
  const el = document.createElement(options.asButton ? 'button' : 'div');
  if (options.asButton) el.type = 'button';

  const sizeClass = options.size ? `uno-size-${options.size}` : '';
  el.className = `uno-card uno-card-back ${sizeClass} ${options.extraClass || ''}`.trim();
  el.innerHTML = `
    <div class="uno-card-inner">
      <div class="uno-back-oval"></div>
      <div class="uno-card-gloss"></div>
      <span class="uno-back-wordmark">LAST!</span>
    </div>
  `;
  return el;
}

// 3D double-sided flip card (starts face-down, add `.flipped` to reveal face-up!)
export function createFlipCardElement(card, options = {}) {
  const wrap = document.createElement('div');
  const sizeClass = options.size ? `uno-size-${options.size}` : '';
  wrap.className = `uno-flip-card ${sizeClass} ${options.extraClass || ''}`.trim();

  const inner = document.createElement('div');
  inner.className = 'uno-flip-inner';

  const backFace = createCardBackElement({ size: options.size, extraClass: 'uno-flip-face uno-flip-back' });
  const frontFace = createCardElement(card, { size: options.size, extraClass: 'uno-flip-face uno-flip-front' });

  inner.appendChild(backFace);
  inner.appendChild(frontFace);
  wrap.appendChild(inner);
  return wrap;
}

export function formatCardName(card) {
  if (!card) return '';
  const colorMap = { red: 'Red', blue: 'Blue', green: 'Green', yellow: 'Yellow', wild: 'Wild' };
  const valMap = {
    skip: 'Skip',
    reverse: 'Reverse',
    draw2: '+2',
    wild: 'Wild',
    wild4: 'Wild +4',
  };
  if (card.color === 'wild') return valMap[card.value] || 'Wild';
  return `${colorMap[card.color] || card.color} ${valMap[card.value] || card.value}`;
}
