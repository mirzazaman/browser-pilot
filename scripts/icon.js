// The store wants 16 px of empty space around the 128 px icon. The small ones fill their box to stay readable.
export const svg = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${size === 128 ? "-17 -17 162 162" : "0 0 128 128"}">
<rect x="4" y="4" width="120" height="120" rx="30" fill="#6d28d9"/>
<path d="M40 30 L40 92 L56 78 L67 101 L80 95 L69 73 L90 71 Z" fill="#fff" stroke="#fff" stroke-width="5" stroke-linejoin="round"/>
<circle cx="93" cy="37" r="11" fill="#fbbf24"/></svg>`;
