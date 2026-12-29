// An architectural illustration, not a prediction of the generated image.
export function roomPreview({ preset, aspect, seed }) {
  const detailed = preset === 'detailed', quick = preset === 'quick'
  const flip = seed % 2, shift = (seed % 5 - 2) * 14
  const view = aspect === 'square' ? '120 0 720 720' : aspect === 'wide' ? '0 90 960 540' : aspect === 'broad' ? '0 40 960 640' : '0 0 960 720'
  const boards = Array.from({ length: detailed ? 25 : quick ? 7 : 15 }, (_, i) => {
    const x = 45 + i * (880 / (detailed ? 24 : quick ? 6 : 14))
    return `<path d="M${x} 720  L${320 + x * .36} 430"/>`
  }).join('')
  const leaves = Array.from({ length: detailed ? 18 : quick ? 7 : 13 }, (_, i) => {
    const y = 348 + i * 8, side = i % 2 ? 1 : -1
    return `<path d="M781 ${y + 21}q${side * 47} -${30 + i % 3 * 6} ${side * 31} -35q${side * -22} -4 ${side * -31} 35" fill="${i % 3 ? '#637a5b' : '#8a9b70'}"/>`
  }).join('')
  const details = detailed ? `<g stroke="#a8987b" stroke-width=".9" opacity=".4"><path d="M355 545q24 -8 42 -2m-14 18q36 -7 71 -5m-84 21q31 -6 58 -2"/><path d="M203 482q37 4 58 0m-63 15q47 5 90 -2"/></g><g fill="#d4c8b5" opacity=".28"><circle cx="364" cy="166" r="1"/><circle cx="421" cy="173" r="1"/><circle cx="474" cy="152" r="1"/><circle cx="684" cy="327" r="1"/></g>` : ''
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}">
    <defs>
      <linearGradient id="ceiling" x2="0" y2="1"><stop stop-color="#f6f3eb"/><stop offset="1" stop-color="#e8e3d7"/></linearGradient>
      <linearGradient id="wall" x2="1" y2=".7"><stop stop-color="#ece9df"/><stop offset=".7" stop-color="#e6e2d5"/><stop offset="1" stop-color="#d6d3c6"/></linearGradient>
      <linearGradient id="side" x2="1" y2=".2"><stop stop-color="#c9cec3"/><stop offset="1" stop-color="#e4e6db"/></linearGradient>
      <linearGradient id="floor" x2=".3" y2="1"><stop stop-color="#d9bea0"/><stop offset="1" stop-color="#b09679"/></linearGradient>
      <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#bad0d8"/><stop offset="1" stop-color="#e4e8db"/></linearGradient>
      <linearGradient id="fabric" x2=".4" y2="1"><stop stop-color="#d3d7cb"/><stop offset="1" stop-color="#a9b4a4"/></linearGradient>
      <linearGradient id="table" x2="1" y2=".8"><stop stop-color="#dbc3a0"/><stop offset="1" stop-color="#b59a75"/></linearGradient>
      <radialGradient id="sun"><stop stop-color="#fff9e9" stop-opacity=".65"/><stop offset="1" stop-color="#fff9e9" stop-opacity="0"/></radialGradient>
      <radialGradient id="shadow"><stop stop-color="#5d5746" stop-opacity=".28"/><stop offset="1" stop-color="#5d5746" stop-opacity="0"/></radialGradient>
      <filter id="objectShadow" x="-40%" y="-40%" width="180%" height="190%"><feDropShadow dx="1" dy="6" stdDeviation="5" flood-color="#655944" flood-opacity=".15"/></filter>
      <filter id="soft"><feGaussianBlur stdDeviation="${quick ? .85 : .08}"/></filter>
      <pattern id="linen" width="4" height="4" patternUnits="userSpaceOnUse"><path d="M0 0h4M0 0v4" stroke="#fff" stroke-width=".5" opacity=".15"/></pattern>
    </defs>
    <g filter="url(#soft)">
      <rect width="960" height="720" fill="#e7e5da"/>
      <path d="M0 0h960L773 111H183Z" fill="url(#ceiling)"/>
      <path d="M0 0L183 111V430L0 720Z" fill="url(#side)"/>
      <path d="M183 111h590v319H183Z" fill="url(#wall)"/>
      <path d="M773 111 960 0v720L773 430Z" fill="#b9c1b3"/>
      <path d="M0 720 183 430h590l187 290Z" fill="url(#floor)"/>
      <path d="M183 111h590M183 111v319m590-319v319" stroke="#b9b9aa" stroke-width="1" opacity=".2"/>
      <path d="M0 686 183 420h590l187 266v17L773 433H183L0 703Z" fill="#f1ede3" opacity=".7"/>
      <g stroke="#aa9075" stroke-width="1" opacity=".28" fill="none">${boards}</g>
      <g transform="${flip ? 'translate(960 0) scale(-1 1)' : ''}">
        <rect x="426" y="160" width="274" height="258" rx="3" fill="#b5ab96"/>
        <rect x="433" y="166" width="260" height="244" fill="#eeede3"/>
        <rect x="441" y="174" width="244" height="228" fill="url(#sky)"/>
        <ellipse cx="564" cy="208" rx="99" ry="56" fill="url(#sun)"/>
        <path d="M441 326 479 288 530 311 594 259 649 308 685 289v113H441Z" fill="#adb9a0"/>
        <path d="M441 355 488 333 533 348 581 317 630 340 685 321v81H441Z" fill="#8f9f85"/>
        <path d="M441 378q74 -44 130 -10t114 -17v51H441Z" fill="#738d78"/>
        <path d="M561 174v228M441 310h244" stroke="#e9e6d8" stroke-width="6"/>
        <path d="M433 411h260v7H433Z" fill="#f6f2e7"/>
        <path d="M446 417h244l-84 247-301-69Z" fill="#fff1c9" opacity=".3"/>
        <path d="M561 418 451 629m-9-106 214 55" stroke="#b7a788" stroke-width="7" opacity=".12"/>
        <rect x="245" y="208" width="112" height="143" rx="2" fill="#bcb49f" filter="url(#objectShadow)"/>
        <rect x="250" y="213" width="102" height="133" fill="#f3eee3"/>
        <path d="M274 241h60v63h-60Z" fill="#d6d9c8"/><path d="M281 304v-28q0-26 22-26t23 26v28Z" fill="#9eae98"/><circle cx="313" cy="257" r="9" fill="#e0c5a4"/>
      </g>
      <ellipse cx="466" cy="591" rx="295" ry="95" fill="url(#shadow)"/>
      <path d="M209 555 450 459l290 105-216 133Z" fill="#ece5d4"/>
      <path d="M220 556 450 469l276 96-203 122Z" fill="#eee8dc"/>
      <path d="M224 558 452 473l270 94m-481 5 210-78 240 86" stroke="#d5ccb7" stroke-width="1.5" opacity=".55" fill="none"/>
      <g filter="url(#objectShadow)">
        <path d="M158 445q-5-12 13-19l116-27q16-4 19 12l20 92-156 42Z" fill="url(#fabric)"/>
        <path d="M170 442 290 416 310 496l-132 31Z" fill="url(#linen)"/>
        <path d="M157 500 288 469l111 38-149 45Z" fill="#d8dbce"/>
        <path d="M160 500v29l87 43 151-49v-16l-149 45Z" fill="#a5afa0"/>
        <path d="M163 476q-9-4-9 9v43q0 12 13 13l21 4v-59Z" fill="#b4bdac"/>
        <path d="M302 462q-8-4-8 8v46l19 11 17-6v-48Z" fill="#bdc5b4"/>
        <path d="M178 541v33m179-40v27" stroke="#8a7c64" stroke-width="8"/>
        <path d="M213 430 255 420q9-2 11 8l7 47-49 12Z" fill="#e5e2d5"/>
      </g>
      <g transform="translate(${shift} 0)" filter="url(#objectShadow)">
        <path d="M365 568v58m161-37v31" stroke="#8c795c" stroke-width="12" stroke-linecap="round"/>
        <ellipse cx="444" cy="565" rx="118" ry="45" fill="#a58c66"/>
        <ellipse cx="444" cy="558" rx="118" ry="45" fill="url(#table)"/>
        <path d="M334 547q107-52 220 10" stroke="#ead8bb" stroke-width="1" fill="none" opacity=".5"/>
        <ellipse cx="449" cy="547" rx="30" ry="13" fill="#c8b692"/>
        <ellipse cx="444" cy="541" rx="28" ry="12" fill="#eee6d3"/>
        <path d="M424 540v-27q17-13 36-1v27q-17 9-36 1Z" fill="#f5f0e3"/>
        <ellipse cx="442" cy="512" rx="18" ry="7" fill="#dfd8c8"/><ellipse cx="442" cy="512" rx="12" ry="4" fill="#9a8062"/>
        <path d="M461 516q20-2 11 16l-11 1" fill="none" stroke="#ebe3d1" stroke-width="5"/>
        <path d="M485 554 522 546l10 8-37 9Z" fill="#eeece0"/><path d="M495 563 532 554v5l-37 10Z" fill="#bebba9"/>
      </g>
      <g filter="url(#objectShadow)">
        <path d="M590 461q-1-9 11-10l62-5q11-1 13 10l12 61-81 4Z" fill="#c9cbbc"/>
        <path d="M599 500 664 492l48 25-73 16Z" fill="#e0e0d2"/>
        <path d="M612 520v56m79-49v36" stroke="#9a876b" stroke-width="8"/>
        <path d="M602 488 615 535m60-50 20 39" stroke="#ac9879" stroke-width="6" stroke-linecap="round"/>
      </g>
      <g><ellipse cx="785" cy="544" rx="41" ry="12" fill="url(#shadow)"/><path d="M757 490q25-8 49 0l-7 48q-19 9-35 0Z" fill="#c5b69f"/><ellipse cx="782" cy="490" rx="25" ry="8" fill="#aaa58c"/><path d="M781 493V362" stroke="#78846a" stroke-width="3"/>${leaves}</g>
      <g filter="url(#objectShadow)"><ellipse cx="853" cy="538" rx="28" ry="8" fill="#b8afa0"/><path d="M853 537V330" stroke="#a49b88" stroke-width="3"/><path d="M813 331 827 270h53l14 61Z" fill="#efebdc"/><ellipse cx="853" cy="331" rx="41" ry="8" fill="#dad3bf"/></g>
      ${details}
      <ellipse cx="569" cy="391" rx="361" ry="298" fill="url(#sun)" opacity=".24"/>
    </g>
  </svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}
