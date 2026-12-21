import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CUSTOM_DESIGN } from '../src/data/customization.ts';
import {
  addDesignLayer,
  createDefaultStudio,
  replaceTeamLogo,
} from '../src/services/designStudio.ts';
import { runProductionPreflight } from '../src/services/productionPreflight.ts';

const preview =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAADZSiLoAAAAA3NCSVQICAjb4U/gAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
function file(name, id, side) {
  return {
    name,
    preview,
    metadata: {
      sourceMimeType: 'image/png',
      sourceSha256: id.repeat(64),
      sourceBytes: 160,
      pixelWidth: side,
      pixelHeight: side,
    },
  };
}
const first = file('small.png', '1', 64);
const replacement = file('large.png', '2', 2304);
const logos = (design) => design.studio.layers.filter((layer) => layer.type === 'logo');

test('removal drops only linked artwork and leaves no stale logo blocker', () => {
  const original = replaceTeamLogo(DEFAULT_CUSTOM_DESIGN, first);
  const small = runProductionPreflight({
    design: original,
    studio: original.studio,
    attachedLogo: first.metadata,
  });
  assert.ok(small.blockers.some((x) => x.code === 'raster_below_minimum_dpi'));
  assert.equal(
    small.blockers.some((x) => x.code === 'source_checksum_missing'),
    false,
  );
  const clean = replaceTeamLogo(original);
  assert.deepEqual(logos(clean), []);
  assert.equal(clean.logoPreview, '');
  assert.equal(runProductionPreflight({ design: clean, studio: clean.studio }).readyForQuote, true);
  assert.equal(logos(original).length, 1);
});
test('replacement keeps placement and geometry, including both sides, and leaves unrelated assets intact', () => {
  const draft = replaceTeamLogo(DEFAULT_CUSTOM_DESIGN, first);
  const linked = logos(draft)[0];
  draft.studio = addDesignLayer(draft.studio, { ...linked, view: 'back', x: 22, width: 12 });
  draft.studio = addDesignLayer(draft.studio, {
    ...linked,
    sourceSha256: '3'.repeat(64),
    label: 'Sponsor',
  });
  const next = replaceTeamLogo(draft, replacement);
  const [front, back, sponsor] = logos(next);
  assert.equal(front.id, linked.id);
  assert.deepEqual([back.x, back.width, back.view], [22, 12, 'back']);
  for (const layer of [front, back]) {
    assert.equal(layer.sourceSha256, replacement.metadata.sourceSha256);
    assert.equal(layer.pixelWidth, 2304);
    assert.equal(layer.sourceFileName, 'large.png');
  }
  assert.equal(sponsor.sourceSha256, '3'.repeat(64));
  assert.deepEqual(logos(replaceTeamLogo(next)), [sponsor]);
});
test('quote resolution comes from the matching attachment and cannot authorize manufacturing or unrelated previews', () => {
  const design = replaceTeamLogo(DEFAULT_CUSTOM_DESIGN, replacement);
  const check = (attachedLogo, factoryApproval = null) =>
    runProductionPreflight({ design, studio: design.studio, attachedLogo, factoryApproval });
  const valid = check(replacement.metadata);
  assert.equal(valid.readyForQuote, true);
  assert.equal(valid.readyForManufacturing, false);
  assert.equal(valid.rasterAssets[0].pixelWidth, 2304);
  assert.equal(valid.rasterAssets[0].dimensionSource, 'attached_image');
  for (const stale of [
    check(null),
    check(first.metadata),
    check(replacement.metadata, { approved: true }),
  ]) {
    assert.equal(stale.rasterAssets[0].pixelWidth, 2);
    assert.equal(stale.readyForQuote, false);
    assert.equal(stale.readyForManufacturing, false);
  }
});
test('older drafts can remove an unhashed team layer without deleting the other logo', () => {
  const design = { ...DEFAULT_CUSTOM_DESIGN, logoPreview: preview };
  const studio = addDesignLayer(createDefaultStudio(design), { type: 'logo', content: 'other' });
  const cleared = replaceTeamLogo({ ...design, studio });
  assert.deepEqual(
    logos(cleared).map((l) => l.content),
    ['other'],
  );
});
