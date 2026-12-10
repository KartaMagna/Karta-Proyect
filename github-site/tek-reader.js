const panelWidth = 183;
const panelHeight = 292;

const symbols = [
  {y:103, on:[[0,-5],[0,-3],[-4,0],[0,0],[4,0],[0,3],[0,5]], off:[[-3,-3],[3,-3],[-3,3],[3,3]]},
  {y:119, on:[[-1,-4],[1,-4],[-1,-2],[-1,0],[2,0],[1,2]], off:[[-4,-3],[4,-3],[-3,3],[4,4]]},
  {y:152, on:[[4,-3],[2,-1],[1,0],[-2,1],[-1,3]], off:[[-4,-3],[-3,-2],[3,5],[5,2]]},
  {y:169, on:[[0,-4],[2,-3],[-2,0],[1,0],[3,2],[0,3],[-3,3]], off:[[-5,-5],[5,-5],[0,5],[-6,1]]}
];

function makeCanvas(width, height) {
  return Object.assign(document.createElement('canvas'), {width, height});
}

function drawPanel(image, bounds) {
  const scale = Math.min(4, Math.max(1, bounds.width / panelWidth));
  const canvas = makeCanvas(Math.round(panelWidth * scale), Math.round(panelHeight * scale));
  canvas.getContext('2d').drawImage(
    image, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, canvas.width, canvas.height
  );
  return canvas;
}

export function locatePanel(image) {
  const scanScale = Math.min(1, 900 / Math.max(image.width, image.height));
  const canvas = makeCanvas(Math.round(image.width * scanScale), Math.round(image.height * scanScale));
  const context = canvas.getContext('2d', {willReadFrequently:true});
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const {width, height} = canvas;
  const pixels = context.getImageData(0, 0, width, height).data;
  const mask = new Uint8Array(width * height);
  for (let index = 0; index < mask.length; index++) {
    const p = index * 4;
    mask[index] = Math.min(pixels[p], pixels[p + 1], pixels[p + 2]) >= 110 ? 1 : 0;
  }

  function score(x, y, scale) {
    let sum = 0;
    let count = 0;
    let life = 0;
    const bright = (dx, dy) => mask[Math.round(y + dy * scale) * width + Math.round(x + dx * scale)] ?? 0;
    for (const [index, symbol] of symbols.entries()) {
      let hits = 0;
      for (const [dx, dy] of symbol.on) hits += bright(dx, dy + symbol.y - 103);
      for (const [dx, dy] of symbol.off) hits += 1 - bright(dx, dy + symbol.y - 103);
      const total = symbol.on.length + symbol.off.length;
      if (index === 0) life = hits / total;
      if (index === 0 && life < .8) return 0;
      sum += hits;
      count += total;
    }
    return sum / count;
  }

  const nearPanelAspect = Math.abs(width / height - panelWidth / panelHeight) < .075;
  if (nearPanelAspect) {
    const aspectScale = Math.min(width / panelWidth, height / panelHeight);
    const expected = score(20 * aspectScale, 103 * aspectScale, aspectScale);
    if (expected >= .82) return {x:0,y:0,width:image.width,height:image.height,detected:true};
  }

  let best = {score:.86};
  const maxScale = Math.min(width / panelWidth, height / panelHeight);
  for (let scale = .58; scale <= maxScale * 1.012; scale *= 1.055) {
    const step = Math.max(1, Math.floor(scale / 1.3));
    const x0 = Math.max(12, Math.floor(scale * 20) - 2);
    const x1 = Math.min(width - 4, Math.ceil(width - scale * (panelWidth - 20)) + 3);
    const y0 = Math.max(12, Math.floor(scale * 103) - 3);
    const y1 = Math.min(height - 4, Math.ceil(height - scale * (panelHeight - 103)) + 3);
    for (let y = y0; y < y1; y += step) {
      for (let x = x0; x < x1; x += step) {
        const p = y * width + x;
        if (!mask[p] || !mask[p - 1] || !mask[p + 1] || !mask[p - width] || !mask[p + width]) continue;
        const rating = score(x, y, scale);
        if (rating > best.score) best = {x,y,scale,score:rating};
      }
    }
  }
  if (best.x === undefined) {
    return {x:0,y:0,width:image.width,height:image.height,detected:nearPanelAspect};
  }
  const initial = best;
  for (let dScale = -.045; dScale <= .05; dScale += .008) {
    const scale = initial.scale * (1 + dScale);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const x = initial.x + dx;
        const y = initial.y + dy;
        const rating = score(x, y, scale);
        if (rating > best.score) best = {x,y,scale,score:rating};
      }
    }
  }
  const panelScale = best.scale / scanScale;
  const x = Math.max(0, (best.x - 20 * best.scale) / scanScale);
  const y = Math.max(0, (best.y - 103 * best.scale) / scanScale);
  return {
    x, y,
    width: Math.min(image.width - x, panelWidth * panelScale),
    height: Math.min(image.height - y, panelHeight * panelScale),
    detected:true
  };
}

const statZones = [
  [28,95,175,111], [28,111,175,128], [28,127,175,144], [28,144,175,160],
  [28,160,175,177], [28,177,175,193], [28,193,175,210], [28,210,175,225]
];
const swatchCenters = [26, 53, 80.5, 106, 132.5, 158];
const statChars = '0123456789.,%/NAna()[]|Il ';
function pixelCrop(panel, [left, top, right, bottom]) {
  const sx = panel.width / panelWidth;
  const sy = panel.height / panelHeight;
  return panel.getContext('2d').getImageData(
    Math.round(left * sx), Math.round(top * sy),
    Math.round((right - left) * sx), Math.round((bottom - top) * sy)
  );
}

function luminance(r, g, b) {
  return .299 * r + .587 * g + .114 * b;
}

function localBackground(gray, width, height, darkText) {
  const columns = Array.from({length:width}, (_, x) => {
    const values = Array.from({length:height}, (_, y) => gray[y*width+x]).sort((a,b) => a-b);
    return values[Math.floor((height-1) * (darkText ? .72 : .28))];
  });
  const radius = Math.max(1, Math.round(height/8));
  return columns.map((value,x) => {
    const nearby = columns.slice(Math.max(0,x-radius),x+radius+1).sort((a,b) => a-b);
    return (value + 2*nearby[Math.floor(nearby.length/2)])/3;
  });
}

function prep(panel, bounds, {threshold = 110, channel = 'gray', darkText = false, adaptive = false} = {}) {
  const pixels = pixelCrop(panel, bounds);
  const {width,height,data} = pixels;
  const gray = new Float32Array(width*height);
  for (let index = 0; index < gray.length; index++) {
    const p = index*4;
    gray[index] = channel === 'min'
      ? Math.min(data[p],data[p+1],data[p+2])
      : luminance(data[p],data[p+1],data[p+2]);
  }
  const background = adaptive ? localBackground(gray,width,height,darkText) : null;
  for (let index = 0; index < gray.length; index++) {
    const p = index*4;
    const value = gray[index];
    let shade;
    if (background) {
      const base = background[index%width];
      const signal = darkText ? base-value : value-base;
      shade = 255 - Math.max(0, Math.min(255, (signal-threshold)*8));
    } else {
      const contrasted = Math.max(0, Math.min(255, (value-threshold+25)*5));
      shade = darkText ? contrasted : 255-contrasted;
    }
    data[p] = data[p+1] = data[p+2] = shade;
    data[p+3] = 255;
  }
  const small = makeCanvas(width,height);
  small.getContext('2d').putImageData(pixels,0,0);
  const targetHeight = 88;
  const targetWidth = Math.round(targetHeight * width / height);
  const canvas = makeCanvas(targetWidth + 32, targetHeight + 32);
  const context = canvas.getContext('2d');
  context.fillStyle = 'white';
  context.fillRect(0,0,canvas.width,canvas.height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(small,16,16,targetWidth,targetHeight);
  return canvas;
}

function medianColor(panel, bounds) {
  const {data} = pixelCrop(panel, bounds);
  const channels = [[],[],[]];
  for (let p = 0; p < data.length; p += 4) {
    channels.forEach((list, i) => list.push(data[p+i]));
  }
  return channels.map(values => values.sort((a,b) => a-b)[Math.floor(values.length/2)]);
}

function swatch(panel, center) {
  const [r,g,b] = medianColor(panel, [center-10,245,center-6,255]);
  const nearby = medianColor(panel, [center-10,237,center-6,240]);
  const contrast = Math.max(...[r,g,b].map((value, i) => Math.abs(value-nearby[i])));
  const hex = '#' + [r,g,b].map(value => value.toString(16).padStart(2,'0')).join('');
  return {hex, contrast, luminance:.299*r + .587*g + .114*b};
}

function parsePoints(text) {
  const parts = text.trim().match(/^(\d{1,4})\s*[|\]\/:;,]\s*(\d{1,4})\s*[|\]\/:;,]\s*(\d{1,4})(?!\d)/);
  if (parts) return parts.slice(1,4);
  const clearSeparators = text.trim().replace(/\s+[Il]\s+/g,'|').split('|');
  if (clearSeparators.length !== 3) return [];
  return clearSeparators.map(part => {
    const value = part.trim().replace(/[\])]$/, '').trim();
    return /^\d{1,4}$/.test(value) ? value : '';
  });
}

function parseStat(text, row) {
  const line = text.trim();
  if (/^N\s*\/?\s*A$/i.test(line)) return {quantity:'N/A', points:[], score:8};
  const pointMarker = line.search(/[\[(]/);
  const amount = (pointMarker < 0 ? line : line.slice(0,pointMarker)).replace(/[Il]/g, '1');
  const points = pointMarker < 0 ? [] : parsePoints(line.slice(pointMarker+1));
  let score = 0;
  let quantity = '';
  if (row <= 5) {
    const pair = amount.match(/^\s*([\d., ]+?)\s*\/\s*([\d., ]+)\s*$/);
    if (pair) {
      const counts = pair.slice(1,3).map(value => value.replace(/\s+/g,''));
      if (counts.every(value => /^(?:\d+(?:[.,]\d{1,2})?|\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?)$/.test(value))) {
        quantity = counts.join(' / ');
        score = 8 + counts.filter(value => /[.,]\d$/.test(value)).length;
      }
    }
  } else if (/^\s*\d+(?:[.,]\d+)*\s*%?\s*$/.test(amount)) {
    quantity = amount.replace(/\s+/g,'').replace(/%?$/,'%');
    score = amount.includes('%') ? 9 : 3;
  }
  return {quantity, points, score};
}

function vote(list, getValue, rate) {
  const choices = new Map();
  for (const candidate of list) {
    const value = getValue(candidate);
    if (!value) continue;
    const item = choices.get(value) ?? {value,weight:0,count:0,confidence:0};
    item.weight += rate(candidate);
    item.count++;
    item.confidence = Math.max(item.confidence,candidate.confidence);
    choices.set(value,item);
  }
  const [winner, runnerUp] = [...choices.values()].sort((a,b) => b.weight-a.weight);
  const closeCall = runnerUp && (winner.count === 1 || runnerUp.weight >= winner.weight*.68);
  const singleWeakReading = winner?.count === 1 && winner.confidence < 72;
  const uncertain = Boolean(closeCall || singleWeakReading);
  return {value:winner?.value ?? '', count:winner?.count ?? 0, uncertain};
}

function readVotes(results) {
  const quantity = vote(results, item => item.quantity, item => item.score + item.confidence/50);
  const points = Array.from({length:3}, (_,index) => vote(
    results,
    item => item.points[index],
    item => (item.points.filter(Boolean).length === 3 ? 5 : 2) + item.confidence/40
  ));
  return [quantity,...points];
}

async function readStat(recognize, row) {
  const results = [];
  async function pass(options) {
    const {text,confidence} = await recognize(statZones[row], options);
    results.push({...parseStat(text,row),confidence});
  }
  for (const threshold of [95,115,130]) await pass({threshold});
  const expectedPoints = ![2,7].includes(row);
  let readings = readVotes(results);
  const [quantity,...points] = readings;
  if (quantity.count < 2 || quantity.uncertain || (expectedPoints && points.some(point => point.count < 2 || point.uncertain))) {
    await pass({adaptive:true,threshold:13});
    await pass({adaptive:true,threshold:22,channel:'min'});
    readings = readVotes(results);
  }
  return readings;
}

const titlePattern = /^(.*?)\s*[-–—:]?\s*\b(?:Lv[lI1]|Lv\.?|Level|Niv(?:el)?\.?)\s*(\d{1,5})\b/i;

export async function readTek(image, bounds, progress = () => {}, current = () => true, externalOcr = false) {
  const panel = drawPanel(image, bounds);
  if (!current()) return null;
  const { default: { createWorker } } = await import('./ocr/tesseract.js');
  const root = new URL('./ocr/', import.meta.url);
  const ocrAssets = externalOcr ? {
    workerPath:'https://cdn.jsdelivr.net/npm/tesseract.js@v5.0.0/dist/worker.min.js',
    corePath:'https://cdn.jsdelivr.net/npm/tesseract.js-core@v5.0.0',
    langPath:'https://tessdata.projectnaptha.com/4.0.0'
  } : {
    workerPath:new URL('worker.min.js',root).href,
    corePath:new URL('tesseract-core-lstm.js',root).href,
    langPath:root.href
  };
  let fail;
  const workerError = new Promise((_,reject) => {
    fail = message => reject(new Error(String(message)));
  });
  const worker = await Promise.race([
    createWorker('eng', 1, {
      ...ocrAssets,
      workerBlobURL:false,
      cacheMethod:'none',
      errorHandler:fail
    }),
    workerError
  ]);
  try {
    const recognize = async (zone, options, mode = '7', chars = statChars) => {
      await worker.setParameters({tessedit_pageseg_mode:mode,tessedit_char_whitelist:chars});
      const {data} = await worker.recognize(prep(panel, zone, options));
      return {text:data.text.trim(),confidence:data.confidence};
    };

    let title = await recognize([83,25,178,43],{threshold:112},'7','');
    let nameMatch = title.text.match(titlePattern);
    if (!nameMatch) {
      const second = await recognize([83,25,178,43],{adaptive:true,threshold:15},'7','');
      nameMatch = second.text.match(titlePattern);
      if (nameMatch || second.confidence > title.confidence) title = second;
    }
    let tribe = await recognize([82,52,178,70],{threshold:110},'7','');
    if (tribe.confidence < 55) {
      const second = await recognize([82,52,178,70],{adaptive:true,threshold:15},'7','');
      if (second.confidence > tribe.confidence) tribe = second;
    }
    const [r,g,b] = medianColor(panel,[13,17,19,23]);
    const sex = r > g * 1.28 && b > g * 1.25 && r > 125
      ? 'F'
      : b > 140 && g > r * 1.35 && b > r * 1.35 ? 'M' : '';
    const stats = [];
    const review = [];
    for (const [row] of statZones.entries()) {
      if (!current()) return null;
      const readings = await readStat(recognize,row);
      stats.push(readings.map((reading,index) => {
        if (reading.uncertain) review.push('s' + row + '-' + index);
        return reading.value;
      }));
      progress('Leyendo estadísticas (' + (row+1) + '/8)…');
    }

    const colors = [];
    for (const [region,center] of swatchCenters.entries()) {
      const {hex,contrast,luminance} = swatch(panel,center);
      if (contrast < Math.max(10, Math.min(16, luminance*.17))) {
        colors.push(['','#79b9a7']);
        continue;
      }
      const zone = [center-8,245,center+8,256];
      const darkText = luminance > 78;
      const threshold = darkText ? Math.max(70,luminance-41) : luminance+48;
      const reads = [];
      for (const shift of [-12,10]) {
        reads.push(await recognize(zone,{threshold:threshold+shift,darkText},'7','0123456789'));
      }
      const idVote = item => /^\d{1,4}$/.test(item.text) ? item.text : '';
      const rating = item => 2 + item.confidence/20;
      let id = vote(reads,idVote,rating);
      if (id.count < 2 || id.uncertain) {
        reads.push(await recognize(zone,{adaptive:true,threshold:12,darkText},'8','0123456789'));
        if (luminance < 105 && !reads.some(item => idVote(item))) {
          reads.push(await recognize(zone,{adaptive:true,threshold:12,darkText:!darkText},'8','0123456789'));
        }
        id = vote(reads,idVote,rating);
      }
      if (id.uncertain) review.push('r' + region);
      colors.push([id.value,hex]);
    }
    const mutationsZone = [93,260,166,277];
    const mutation = await recognize(mutationsZone,{threshold:100},'7','0123456789 ');
    let mutations = mutation.text.match(/\d+/g) ?? [];
    if (mutations.length !== 2) {
      const second = await recognize(mutationsZone,{adaptive:true,threshold:15},'7','0123456789 ');
      mutations = second.text.match(/\d+/g) ?? [];
    }
    return {
      name: nameMatch?.[1]?.trim().replace(/\s*[-–—:]\s*$/,'') || (title.confidence >= 65 ? title.text : ''),
      level: nameMatch?.[2] ?? '',
      tribe: tribe.confidence >= 50 && !/^(?:tamed|domesticad[oa]|wild|salvaje)$/i.test(tribe.text) ? tribe.text : '',
      sex, stats, colors, review,
      father:mutations.length === 2 ? mutations[0] : '',
      mother:mutations.length === 2 ? mutations[1] : ''
    };
  } finally {
    await worker.terminate();
  }
}
