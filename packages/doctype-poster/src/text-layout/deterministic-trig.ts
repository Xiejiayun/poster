/** Dedicated arc-layout trigonometry, independent of each runtime's libm.
 *
 * Non-overflowing document arcs use only a few revolutions. The larger bounded
 * domain also accommodates overfull arcs while keeping quadrant * HALF_PI_HIGH
 * exact: the high part has 33 significant bits and the quadrant needs <=20.
 * Beyond this domain, a tiny radius has produced unusable geometry; reject it
 * instead of silently reducing an enormous or non-finite computed angle.
 */
export const MAX_DETERMINISTIC_ARC_ANGLE = 1_000_000;
const TWO_OVER_PI = 0.63661977236758134308;
const HALF_PI_HIGH = 1.57079632673412561417;
const HALF_PI_LOW = 6.07710050650619224932e-11;

/** [sin(angle), cos(angle)] using fixed IEEE operations, without Math.sin/cos. */
export function deterministicSinCos(angle: number): readonly [number, number] {
  if (!Number.isFinite(angle) || Math.abs(angle) > MAX_DETERMINISTIC_ARC_ANGLE) throw new RangeError('弧线计算角度超出范围，请增大半径或缩短文字');
  if (angle === 0) return [angle, 1];
  const quadrant = Math.round(angle * TWO_OVER_PI);
  const reduced = (angle - quadrant * HALF_PI_HIGH) - quadrant * HALF_PI_LOW;
  const square = reduced * reduced;
  // Taylor remainders on [-pi/4, pi/4] are <1e-19 (sin) and <3e-18 (cos).
  // Separate, fixed Horner operations preserve the same rounding in all JS VMs.
  const sine = reduced * (1 + square * (-1 / 6 + square * (1 / 120 + square * (-1 / 5040 + square * (1 / 362880 + square * (-1 / 39916800 + square * (1 / 6227020800 + square * (-1 / 1307674368000 + square / 355687428096000))))))));
  const cosine = 1 + square * (-1 / 2 + square * (1 / 24 + square * (-1 / 720 + square * (1 / 40320 + square * (-1 / 3628800 + square * (1 / 479001600 + square * (-1 / 87178291200 + square / 20922789888000)))))));
  switch ((quadrant % 4 + 4) % 4) {
    case 0: return [sine, cosine];
    case 1: return [cosine, -sine];
    case 2: return [-sine, -cosine];
    default: return [-cosine, sine];
  }
}
