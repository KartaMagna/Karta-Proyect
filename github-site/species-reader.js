const size = 24;

function signature(image, crop) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 72;
  const context = canvas.getContext('2d', {willReadFrequently:true});
  context.drawImage(image,crop.x,crop.y,crop.width,crop.height,0,0,72,72);
  const {data} = context.getImageData(0,0,72,72);
  const mask = new Float32Array(72*72);
  let minX = 72, minY = 72, maxX = 0, maxY = 0, hits = 0;
  for (let y = 1; y < 71; y++) {
    for (let x = 1; x < 71; x++) {
      const i = y*72+x;
      const [red,green,blue] = [data[i*4],data[i*4+1],data[i*4+2]];
      const cyan = Math.min(green,blue);
      if (cyan < 54 || blue < green*.73 || cyan-red < 28) continue;
      mask[i] = Math.min(1,(cyan-red-20)/104);
      if (mask[i] <= .2) continue;
      minX = Math.min(minX,x);
      minY = Math.min(minY,y);
      maxX = Math.max(maxX,x);
      maxY = Math.max(maxY,y);
      hits++;
    }
  }
  const width = maxX-minX+1, height = maxY-minY+1;
  if (hits < 65 || hits > 2100 || width < 14 || height < 12) return '';
  const ratio = (size-4)/Math.max(width,height);
  const offsetX = (size-width*ratio)/2;
  const offsetY = (size-height*ratio)/2;
  const bins = new Float32Array(size*size);
  for (let y=minY; y<=maxY; y++) {
    for (let x=minX; x<=maxX; x++) {
      if (!mask[y*72+x]) continue;
      const bx = Math.floor(offsetX+(x-minX)*ratio);
      const by = Math.floor(offsetY+(y-minY)*ratio);
      bins[by*size+bx] += mask[y*72+x]*ratio*ratio;
    }
  }
  return Array.from(bins,value=>Math.min(15,Math.round(value*21)).toString(16)).join('');
}

export function matchSpecies(hologram, records) {
  if (!hologram) return {value:'', score:0, ambiguous:false};
  const scores = new Map();
  const query = Array.from(hologram,digit=>Number.parseInt(digit,16));
  const queryNorm = query.reduce((sum,value)=>sum+value*value,0);
  for (const {species, hologram: reference} of records) {
    if (!species || reference?.length !== query.length) continue;
    let product = 0, refNorm = 0;
    for (let index=0; index<query.length; index++) {
      const value = Number.parseInt(reference[index],16);
      product += query[index]*value;
      refNorm += value*value;
    }
    const score = product/Math.sqrt(queryNorm*refNorm);
    if (score > (scores.get(species) ?? 0)) scores.set(species,score);
  }
  const [first,second] = [...scores.entries()].sort((a,b)=>b[1]-a[1]);
  if (!first || first[1] < .86) return {value:'',score:0,ambiguous:false};
  if (second && first[1]-second[1] < .08) return {value:'',score:first[1],ambiguous:true};
  return {value:first[0],score:first[1],ambiguous:false};
}

export function readSpeciesIcon(image, bounds, records) {
  const inset = Math.min(bounds.width*.40,bounds.height*.25);
  const y = bounds.y+bounds.height*.058;
  const xs = [.065,.54];
  const candidates = xs.map(x=>{
    const crop = {x:bounds.x+bounds.width*x,y,width:inset,height:inset};
    const hologram = signature(image,crop);
    return {crop,hologram,match:matchSpecies(hologram,records)};
  });
  const [left,right] = candidates;
  if (left.match.value && right.match.value && left.match.value !== right.match.value &&
      Math.abs(left.match.score-right.match.score) < .08) {
    return {...left,match:{value:'',score:0,ambiguous:true}};
  }
  if (right.match.value && right.match.score > left.match.score) return right;
  if (!left.hologram && right.hologram) return right;
  return left;
}
