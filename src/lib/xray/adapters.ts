import { computePatchGeometry, type GeometryInput, type PatchGeometry } from './patchGeometry';

/**
 * Extension point for future model-specific preprocessing adapters.
 *
 * v0.1 ships exactly one adapter: a generic square-grid simulation. A real
 * adapter must reproduce a model's published preprocessing and set
 * `kind: 'model-preprocessing'` together with a `reference` to its source.
 * None exist yet, and the UI must never present the generic grid as one.
 */
export interface PreprocessingAdapter {
  id: string;
  label: string;
  kind: 'geometry-simulation' | 'model-preprocessing';
  reference?: string;
  compute(input: GeometryInput): PatchGeometry;
}

export const genericGridAdapter: PreprocessingAdapter = {
  id: 'generic-square-grid',
  label: 'Generic square patch grid',
  kind: 'geometry-simulation',
  compute: computePatchGeometry,
};

export const adapters: readonly PreprocessingAdapter[] = [genericGridAdapter];
