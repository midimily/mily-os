// Local line icons. Only fixed paths are ever used.
const icons={
 product:'M3 3h7v8H3zM14 3h7v5h-7zM3 15h7v6H3zM14 12h7v9h-7z',
 trends:'M3 4v16h18M6 15l5-6 4 3 6-8',
 insights:'M11 4c-1 6-2 7-8 8 6 1 7 2 8 8 1-6 2-7 8-8-6-1-7-2-8-8zM19 2v5M16.5 4.5h5M5 18v4M3 20h4',
 resources:'M12 2 2 7l10 5 10-5zM2 12l10 5 10-5M2 17l10 5 10-5',
 diagnostics:'M2 12h5l3-9 4 18 3-9h5',
 rollout:'M4 7v10m16-10v10M7 4h10M7 20h10M4 1a3 3 0 1 0 0 6 3 3 0 1 0 0-6M20 17a3 3 0 1 0 0 6 3 3 0 1 0 0-6M8 12h8m-3-3 3 3-3 3',
 host:'M3 3h18v7H3zM3 14h18v7H3zM6 6.5h1M6 17.5h1',
 application:'M9 4H5a2 2 0 0 0-2 2v14h16V6a2 2 0 0 0-2-2h-2M8 2h6v4H8zM7 12l3 3 5-5',
 usage:'M3 8v11a1 1 0 0 0 1 1h17V7H5a2 2 0 0 1-.5-4H18v4m3 4h-6v5h6',
 synthetic:'M9 3h6m-5 0v7l-6 9a1.3 1.3 0 0 0 1 2h14a1.3 1.3 0 0 0 1-2l-6-9V3M7 15h10',
 refresh:'M20 6v5h-5M4 18v-5h5M4.5 9A8 8 0 0 1 20 11M4 13a8 8 0 0 0 15.5 2',
 more:'M3 6h18M3 12h18M3 18h18',
 intake:'M4 4h16v16H4zM8 9h8m-8 5h3m2 1 2 2 4-5',
 developer:'M8 6 2 12l6 6m8-12 6 6-6 6m-3-15-2 18', down:'m6 9 6 6 6-6', arrow:'M4 12h16m-6-6 6 6-6 6',
 pass:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7.5 12l3 3 6-6',
 fail:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9l6 6m0-6-6 6',
 expired:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',
 unknown:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 3c-1 .4-1 1-1 2m0 3h.01',
 bot:'M12 3v3M5 6h14a1 1 0 0 1 1 1v12H4V7a1 1 0 0 1 1-1M1 11v4m22-4v4M9 11v2m6-2v2m-5 3h4',
 queue:'M3 5h18v14H3zM3 6l9 7 9-7',
};
export function icon(name){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 svg.setAttribute('aria-hidden','true');svg.setAttribute('class','icon');svg.setAttribute('viewBox','0 0 24 24');
 const path=document.createElementNS(svg.namespaceURI,'path');
 path.setAttribute('d',icons[name]);svg.append(path);
 return svg;
}
