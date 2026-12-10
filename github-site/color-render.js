import {baseSpecies} from './species.js?v=8';
import {arkColors} from './ark-colors.js?v=9';
import {renderSpecies} from './ark-render-species.js?v=11';

export const colorsById = new Map(arkColors.map(([id,name,hex]) => [String(id),{name,hex}]));
export const renderOptions = new Map(renderSpecies);

export function renderChoice(dino) {
  const choices = renderOptions.get(baseSpecies(dino.species)) ?? [];
  return choices.find(([name]) => name === dino.renderType)
    ?? choices.find(([name]) => name === dino.species)
    ?? choices[0];
}

export function renderUrls(creature, regions, colors) {
  const image = new URL('https://arkbuddy.app/images/dino-preview/' + encodeURIComponent(creature));
  const full = new URL('https://arkbuddy.app/tools/dino-preview');
  full.searchParams.set('creature',creature);
  const selected = regions.flatMap(index => {
    const id = colors[index]?.[0];
    return colorsById.has(id) ? [index + ':' + id] : [];
  });
  if (selected.length) {
    image.searchParams.set('colors',selected.join(','));
    full.searchParams.set('colors',selected.join(','));
  }
  return {image:image.href,full:full.href};
}
