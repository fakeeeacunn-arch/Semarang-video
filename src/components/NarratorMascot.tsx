import { type CSSProperties, memo } from 'react';
import { MascotPose, MascotSpeaker } from '../story/types';

interface NarratorMascotProps {
  visible: boolean;
  talking: boolean;
  amplitude?: number;
  pointingAngle?: number | null;
  lookX?: number;
  lookY?: number;
  size?: 'md' | 'lg';
  pose?: MascotPose;
  variant?: MascotSpeaker;
}

function clampGaze(val: number): number {
  return Math.max(-1, Math.min(1, Number.isFinite(val) ? val : 0));
}

export const NarratorMascot = memo(function NarratorMascot({
  visible,
  talking,
  amplitude = 0,
  pointingAngle = null,
  lookX = 0,
  lookY = 0,
  size = 'md',
  pose = 'point',
  variant = 'joni',
}: NarratorMascotProps) {
  const isSungkem = pose === 'sungkem';
  const isShout = pose === 'shout';
  const isMasLum = variant === 'maslum';
  const amp = talking ? Math.min(1, Math.max(0, amplitude)) : isShout ? 0.55 : 0;
  const mouthDrop = (isSungkem ? 61.2 : 59.5) + amp * 4.2;
  const mouthWidthOffset = amp * 1.3;
  const showPointer =
    !isSungkem && !isShout && pointingAngle !== null && Number.isFinite(pointingAngle);

  const lx = isSungkem || isShout ? 0 : clampGaze(lookX);
  const ly = isSungkem ? 0.28 : isShout ? -0.15 : clampGaze(lookY);

  // Expressive chibi voice reactions: lifted eyebrows, sparkling eyes, brighter rosy cheeks
  const eyebrowLift = isShout ? -5.2 - amp * 2.4 : -amp * 2.8;
  const eyebrowBounce = isShout ? 18 : amp * 4.5;
  const blushOpacity = (isSungkem ? 0.56 : isShout ? 0.62 : 0.42) + amp * 0.32;
  const blushScale = 1 + amp * 0.14;
  const sparkleScale = talking ? 0.85 + amp * 0.55 : 0.45;
  const sparkleOpacity = talking ? 0.55 + amp * 0.45 : 0.25;
  const headCheerY = (isSungkem ? 3.4 : isShout ? -2.2 : 0) - amp * (isShout ? 2.0 : 1.4);

  // 2.5D head-turn parallax layers (left, right, up, down)
  const headShiftX = lx * 1.7;
  const headShiftY = ly * 1.3 + headCheerY;
  const blangkonShiftX = lx * 2.7;
  // During shout, headwear visibly pops upward in shock!
  const blangkonShiftY = ly * 1.9 + headCheerY * 1.1 + (isShout ? -6.2 - amp * 2.6 : 0);
  const blangkonTilt =
    (isShout ? -14.5 : isSungkem ? -4.2 : isMasLum ? 6.5 : -7.5) +
    lx * 4.2 +
    amp * (isShout ? 2.8 : 1.2);
  const mondolanShiftX = -lx * 4.4;
  const faceShiftX = lx * 5.1;
  const faceShiftY = ly * 3.9 + headCheerY * 0.85;
  const pupilShiftX = lx * 1.9;
  const pupilShiftY = ly * 1.5;

  const sizeClass =
    size === 'lg' ? 'h-24 w-24 sm:h-28 sm:w-28' : 'h-16 w-16 sm:h-[74px] sm:w-[74px]';

  const visibleScaleClass = !visible
    ? 'scale-50 opacity-0'
    : isShout && size === 'md'
      ? 'scale-[1.26] opacity-100'
      : isSungkem && size === 'md'
        ? 'scale-[1.18] opacity-100'
        : 'scale-100 opacity-100';

  const bodyAnimClass = isShout
    ? 'animate-shout-heboh'
    : isSungkem
      ? 'animate-sungkem-bow'
      : 'animate-float-bob';

  const shoutMouthRx = 7.2 + amp * 2.1;
  const shoutMouthRy = 5.4 + amp * 3.5;

  if (isMasLum) {
    const lumMouthY = isSungkem ? 58.2 : 55.2;
    const lumMouthDrop = (isSungkem ? 62.6 : 60.2) + amp * 4.2;
    return (
      <div
        className={`pointer-events-none relative shrink-0 transition-[opacity,transform] duration-500 ${sizeClass} ${visibleScaleClass}`}
        style={{ '--talk-amp': amp.toFixed(3) } as CSSProperties}
        aria-hidden="true"
      >
        <div className={`${bodyAnimClass} relative h-full w-full`}>
          <svg className="block h-full w-full overflow-visible" viewBox="0 0 100 108">
            <defs>
              <linearGradient id="lumpiaBodyGrad" x1="15%" y1="0%" x2="88%" y2="100%">
                <stop offset="0%" stopColor="#ffe19e" />
                <stop offset="48%" stopColor="#e89a38" />
                <stop offset="100%" stopColor="#a65214" />
              </linearGradient>
              <linearGradient id="lumpiaFoldGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#f3b255" />
                <stop offset="100%" stopColor="#94430d" />
              </linearGradient>
              <linearGradient id="iketanBatikGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#854724" />
                <stop offset="100%" stopColor="#3d1e0e" />
              </linearGradient>
              <linearGradient id="daunBawangGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#34d399" />
                <stop offset="100%" stopColor="#059669" />
              </linearGradient>
            </defs>

            <ellipse
              cx="50"
              cy="103"
              rx={isShout ? 18 : 22}
              ry={isShout ? 3.4 : 4.2}
              fill="rgba(2, 9, 16, 0.44)"
            />

            {/* Animated crispy lumpia pointing arm */}
            {showPointer && (
              <g
                transform={`translate(50, 74) rotate(${pointingAngle.toFixed(1)})`}
                style={{ transition: 'transform 0.78s cubic-bezier(0.16, 1, 0.3, 1)' }}
              >
                <g className="animate-point-nudge">
                  <line
                    x1="56"
                    y1="0"
                    x2="78"
                    y2="0"
                    stroke="#34d399"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeDasharray="3 4"
                    opacity="0.78"
                  />
                  <path
                    d="M 23 -4.8 L 46 -4 L 46 4 L 23 4.8 Z"
                    fill="#e89a38"
                    stroke="#071e29"
                    strokeWidth="2.1"
                    strokeLinejoin="round"
                  />
                  <line x1="44" y1="-4" x2="44" y2="4" stroke="#34d399" strokeWidth="2.2" />
                  <path
                    d="M 46 -3.3 L 54 -2.7 C 57.5 -2.3 58.5 -0.8 58.5 0 C 58.5 0.8 57.5 2.3 54 2.7 L 46 3.3 Z"
                    fill="#ffe19e"
                    stroke="#071e29"
                    strokeWidth="2"
                    strokeLinejoin="round"
                  />
                  <circle cx="58.5" cy="0" r="3" fill="#ffd23f" stroke="#071e29" strokeWidth="1.4" />
                </g>
              </g>
            )}

            {/* Crispy Golden Lumpia Body Cylinder */}
            <g
              style={{
                transform: `translate(${headShiftX.toFixed(2)}px, ${headShiftY.toFixed(2)}px)`,
                transition: 'transform 0.14s ease-out',
              }}
            >
              {/* Rebung/filling subtle rounded base rim */}
              <path
                d="M 27 89 Q 50 96 73 89 L 70 97 Q 50 103 30 97 Z"
                fill="#7c3810"
                stroke="#ffd23f"
                strokeWidth="1.3"
              />
              {/* Main crispy lumpia roll */}
              <path
                d="M 24.5 34 C 24.5 22 75.5 22 75.5 34 L 77.5 79 C 77.5 92 67 98 50 98 C 33 98 22.5 92 22.5 79 Z"
                fill="url(#lumpiaBodyGrad)"
                stroke="#ffd23f"
                strokeWidth="2.5"
                strokeLinejoin="round"
              />
              {/* Diagonal folded lumpia wrapper seam & toasted crunch lines */}
              <path
                d="M 23.8 66 Q 50 58 76.2 70 L 75.4 77.5 Q 50 66 24.4 74 Z"
                fill="url(#lumpiaFoldGrad)"
                stroke="#7c3810"
                strokeWidth="1.3"
                opacity="0.88"
              />
              <path
                d="M 27 65.5 Q 50 58.2 73.5 69"
                fill="none"
                stroke="rgba(255, 243, 196, 0.55)"
                strokeWidth="1.1"
                strokeLinecap="round"
              />
              {/* Crispy golden fried wrapper flakes / texture */}
              <circle cx="31" cy="79" r="1.4" fill="#fde68a" opacity="0.7" />
              <circle cx="67" cy="83" r="1.6" fill="#9a4b10" opacity="0.55" />
              <circle cx="37" cy="86" r="1.2" fill="#9a4b10" opacity="0.5" />
              <circle cx="62" cy="74" r="1.1" fill="#fde68a" opacity="0.7" />

              {/* Fresh Emerald Daun Bawang Scarf Knot */}
              <path
                d="M 23 73 Q 50 81 77 73 L 75.5 79.5 Q 50 87 24.5 79.5 Z"
                fill="url(#daunBawangGrad)"
                stroke="#071e29"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
              <path
                d="M 62 77 L 70 88 L 65 90 L 58 79 Z"
                fill="#34d399"
                stroke="#071e29"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
              <circle cx="60" cy="78" r="3.1" fill="#ffd23f" stroke="#071e29" strokeWidth="1.3" />
            </g>

            {/* Expressive Face on the Crispy Lumpia */}
            <g
              style={{
                transform: `translate(${faceShiftX.toFixed(2)}px, ${faceShiftY.toFixed(2)}px)`,
                transition: 'transform 0.13s ease-out',
              }}
            >
              {/* Rosy cheeks */}
              <g
                transform={`translate(32.5, 52.5) scale(${blushScale.toFixed(2)}) translate(-32.5, -52.5)`}
                opacity={blushOpacity.toFixed(2)}
              >
                <ellipse cx="32.5" cy="52.5" rx="5.6" ry="3.6" fill="#ff6b81" />
              </g>
              <g
                transform={`translate(67.5, 52.5) scale(${blushScale.toFixed(2)}) translate(-67.5, -52.5)`}
                opacity={blushOpacity.toFixed(2)}
              >
                <ellipse cx="67.5" cy="52.5" rx="5.6" ry="3.6" fill="#ff6b81" />
              </g>

              {isShout && (
                <path
                  d="M 71.5 34.5 C 74.4 39.2 75.2 42.4 72.6 44.2 C 70.2 45.6 67.8 43.4 68.8 40.5 Z"
                  fill="#7dd3fc"
                  stroke="#071e29"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                />
              )}

              {/* Expressive Eyebrows */}
              <g
                style={{
                  transform: `translateY(${eyebrowLift.toFixed(2)}px)`,
                  transition: 'transform 0.08s ease-out',
                }}
              >
                <path
                  d="M 33.5 37.5 Q 39 34 44.5 37.2"
                  fill="none"
                  stroke="#4a2109"
                  strokeWidth={isShout ? '2.7' : '2.4'}
                  strokeLinecap="round"
                  transform={`rotate(${(-eyebrowBounce).toFixed(1)} 39 36.5)`}
                />
                <path
                  d="M 55.5 37.2 Q 61 34 66.5 37.5"
                  fill="none"
                  stroke="#4a2109"
                  strokeWidth={isShout ? '2.7' : '2.4'}
                  strokeLinecap="round"
                  transform={`rotate(${eyebrowBounce.toFixed(1)} 61 36.5)`}
                />
              </g>

              {/* Eyes */}
              {isSungkem ? (
                <g>
                  <path
                    d="M 33.6 45.8 Q 39 39.8 44.4 45.8"
                    fill="none"
                    stroke="#3b1906"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 55.6 45.8 Q 61 39.8 66.4 45.8"
                    fill="none"
                    stroke="#3b1906"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                  />
                </g>
              ) : isShout ? (
                <g>
                  <ellipse
                    cx="38.5"
                    cy="44.2"
                    rx="6.5"
                    ry="7.3"
                    fill="#ffffff"
                    stroke="#071e29"
                    strokeWidth="1.9"
                  />
                  <ellipse
                    cx="61.5"
                    cy="44.2"
                    rx="6.5"
                    ry="7.3"
                    fill="#ffffff"
                    stroke="#071e29"
                    strokeWidth="1.9"
                  />
                  <circle cx="38.5" cy="44.6" r="1.8" fill="#071e29" />
                  <circle cx="61.5" cy="44.6" r="1.8" fill="#071e29" />
                  <circle cx="40.6" cy="41.8" r="1.3" fill="#ffffff" />
                  <circle cx="63.6" cy="41.8" r="1.3" fill="#ffffff" />
                </g>
              ) : (
                <g className="animate-blink">
                  <ellipse cx="39" cy="45.2" rx="5.1" ry="5.8" fill="#ffffff" stroke="#071e29" strokeWidth="1.1" />
                  <ellipse cx="61" cy="45.2" rx="5.1" ry="5.8" fill="#ffffff" stroke="#071e29" strokeWidth="1.1" />
                  <g
                    style={{
                      transform: `translate(${pupilShiftX.toFixed(2)}px, ${pupilShiftY.toFixed(2)}px)`,
                      transition: 'transform 0.09s ease-out',
                    }}
                  >
                    <circle cx="39" cy="45.6" r="3.3" fill="#071e29" />
                    <circle cx="61" cy="45.6" r="3.3" fill="#071e29" />
                    <circle cx="40.3" cy="43.9" r="1.4" fill="#ffffff" />
                    <circle cx="62.3" cy="43.9" r="1.4" fill="#ffffff" />
                    <g opacity={sparkleOpacity.toFixed(2)}>
                      <path
                        d="M 39 41.6 L 39.6 43.2 L 41.2 43.8 L 39.6 44.4 L 39 46 L 38.4 44.4 L 36.8 43.8 L 38.4 43.2 Z"
                        fill="#fffbeb"
                        transform={`translate(39, 43.8) scale(${(sparkleScale * 0.62).toFixed(2)}) translate(-39, -43.8)`}
                      />
                      <path
                        d="M 61 41.6 L 61.6 43.2 L 63.2 43.8 L 61.6 44.4 L 61 46 L 60.4 44.4 L 58.8 43.8 L 60.4 43.2 Z"
                        fill="#fffbeb"
                        transform={`translate(61, 43.8) scale(${(sparkleScale * 0.62).toFixed(2)}) translate(-61, -43.8)`}
                      />
                    </g>
                  </g>
                </g>
              )}

              {/* Mouth */}
              {isShout ? (
                <g>
                  <ellipse
                    cx="50"
                    cy="59.8"
                    rx={shoutMouthRx.toFixed(2)}
                    ry={shoutMouthRy.toFixed(2)}
                    fill="#071e29"
                    stroke="#071e29"
                    strokeWidth="2.2"
                  />
                  <path
                    d={`M ${(50 - shoutMouthRx * 0.68).toFixed(2)} ${(59.8 - shoutMouthRy * 0.56).toFixed(2)} Q 50 ${(59.8 - shoutMouthRy * 0.88).toFixed(2)} ${(50 + shoutMouthRx * 0.68).toFixed(2)} ${(59.8 - shoutMouthRy * 0.56).toFixed(2)} L ${(50 + shoutMouthRx * 0.52).toFixed(2)} ${(59.8 - shoutMouthRy * 0.34).toFixed(2)} L ${(50 - shoutMouthRx * 0.52).toFixed(2)} ${(59.8 - shoutMouthRy * 0.34).toFixed(2)} Z`}
                    fill="#ffffff"
                  />
                  <ellipse
                    cx="50"
                    cy={(59.8 + shoutMouthRy * 0.42).toFixed(2)}
                    rx={(shoutMouthRx * 0.56).toFixed(2)}
                    ry={(shoutMouthRy * 0.36).toFixed(2)}
                    fill="#ff6b81"
                  />
                </g>
              ) : (
                <path
                  className={talking && amp > 0.04 ? 'animate-talk' : ''}
                  d={`M ${(42.2 - mouthWidthOffset).toFixed(2)} ${lumMouthY} Q 50 ${lumMouthDrop.toFixed(2)} ${(57.8 + mouthWidthOffset).toFixed(2)} ${lumMouthY}${
                    amp > 0.14
                      ? ` Q 50 ${(lumMouthY - 1).toFixed(1)} ${(42.2 - mouthWidthOffset).toFixed(2)} ${lumMouthY} Z`
                      : ''
                  }`}
                  fill={amp > 0.14 ? '#071e29' : 'none'}
                  stroke="#071e29"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </g>

            {/* Expressive Peci / Iketan Batik Khas Semarang (Pops up during shout!) */}
            <g
              style={{
                transform: `translate(${blangkonShiftX.toFixed(2)}px, ${blangkonShiftY.toFixed(2)}px) rotate(${blangkonTilt.toFixed(2)}deg)`,
                transformOrigin: '50px 30px',
                transition: 'transform 0.14s ease-out',
              }}
            >
              {/* Side iketan cloth knot */}
              <path
                d="M 73 22 Q 86 15 86.5 27 L 76 30 Z"
                fill="#5e2f16"
                stroke="#ffd23f"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
              {/* Peci / iketan crown */}
              <path
                d="M 22.5 32.5 C 22.5 14 34 11.5 50 11.5 C 66 11.5 77.5 14 77.5 32.5 Q 50 26 22.5 32.5 Z"
                fill="url(#iketanBatikGrad)"
                stroke="#ffd23f"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              {/* Gold batik diamond parang accents */}
              <path
                d="M 35 21 L 39 17 L 43 21 L 39 25 Z M 46 19.5 L 50 15.5 L 54 19.5 L 50 23.5 Z M 57 21 L 61 17 L 65 21 L 61 25 Z"
                fill="rgba(255, 210, 63, 0.36)"
              />
              {/* Wrapped front batik band */}
              <path
                d="M 21.8 31.5 Q 50 24.5 78.2 31.5 L 77 36.2 Q 50 29.8 23 36.2 Z"
                fill="#6e381c"
                stroke="#ffd23f"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
              <circle cx="50" cy="29.2" r="2.2" fill="#34d399" stroke="#ffd23f" strokeWidth="1" />
            </g>

            {/* Comic Shock Starburst + ?! OR Sparkles */}
            {isShout ? (
              <g>
                <line x1="15" y1="22" x2="7" y2="14" stroke="#ffd23f" strokeWidth="2.5" strokeLinecap="round" />
                <line x1="21" y1="12" x2="17" y2="3" stroke="#ff5a5f" strokeWidth="2.3" strokeLinecap="round" />
                <line x1="85" y1="22" x2="93" y2="14" stroke="#ffd23f" strokeWidth="2.5" strokeLinecap="round" />
                <line x1="79" y1="12" x2="83" y2="3" stroke="#ff5a5f" strokeWidth="2.3" strokeLinecap="round" />
                <text
                  x="13"
                  y="7"
                  fontSize="16"
                  fontWeight="900"
                  textAnchor="middle"
                  fill="#ff5a5f"
                  stroke="#071e29"
                  strokeWidth="3.2"
                  paintOrder="stroke"
                >
                  ?!
                </text>
              </g>
            ) : (
              <>
                <text x="84" y="17" fontSize="11.5" textAnchor="middle" fill="#34d399">
                  ✦
                </text>
                <text x="16" y="22" fontSize="9.5" textAnchor="middle" fill="#ffd23f" opacity="0.82">
                  ✦
                </text>
              </>
            )}

            {/* Panicked Hands-on-Cheeks Pose */}
            {isShout && (
              <g>
                <path
                  d="M 24 81 C 13 75 11.5 63 18 54.5 L 25 58 C 21.5 64 22.8 71 28 74 Z"
                  fill="#e89a38"
                  stroke="#071e29"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                <path
                  d="M 76 81 C 87 75 88.5 63 82 54.5 L 75 58 C 78.5 64 77.2 71 72 74 Z"
                  fill="#e89a38"
                  stroke="#071e29"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                <path
                  d="M 18.5 55.5 C 16.2 49.5 18.2 43.8 22.2 44 C 24.8 44.1 26.2 47.6 25.8 53 L 24.4 56.8 Z"
                  fill="#ffe19e"
                  stroke="#071e29"
                  strokeWidth="1.9"
                  strokeLinejoin="round"
                />
                <path
                  d="M 81.5 55.5 C 83.8 49.5 81.8 43.8 77.8 44 C 75.2 44.1 73.8 47.6 74.2 53 L 75.6 56.8 Z"
                  fill="#ffe19e"
                  stroke="#071e29"
                  strokeWidth="1.9"
                  strokeLinejoin="round"
                />
              </g>
            )}

            {/* Sungkem Closing Pose */}
            {isSungkem && (
              <g>
                <path
                  d="M 23.5 81 Q 29 90.5 44.5 84 L 46.2 77 Q 34 80 27 73.5 Z"
                  fill="#e89a38"
                  stroke="#071e29"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                <path
                  d="M 76.5 81 Q 71 90.5 55.5 84 L 53.8 77 Q 66 80 73 73.5 Z"
                  fill="#e89a38"
                  stroke="#071e29"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                <line x1="44.2" y1="84" x2="46.2" y2="77" stroke="#34d399" strokeWidth="2.1" strokeLinecap="round" />
                <line x1="55.8" y1="84" x2="53.8" y2="77" stroke="#34d399" strokeWidth="2.1" strokeLinecap="round" />
                <path
                  d="M 50 64.5 C 46.2 66.2 44.2 73.5 45.2 81.8 L 50 84.8 L 54.8 81.8 C 55.8 73.5 53.8 66.2 50 64.5 Z"
                  fill="#ffe19e"
                  stroke="#071e29"
                  strokeWidth="1.9"
                  strokeLinejoin="round"
                />
                <line x1="50" y1="65.6" x2="50" y2="83.8" stroke="#c26a19" strokeWidth="1.25" strokeLinecap="round" />
              </g>
            )}
          </svg>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`pointer-events-none relative shrink-0 transition-[opacity,transform] duration-500 ${sizeClass} ${visibleScaleClass}`}
      style={{ '--talk-amp': amp.toFixed(3) } as CSSProperties}
      aria-hidden="true"
    >
      <div className={`${bodyAnimClass} relative h-full w-full`}>
        <svg className="block h-full w-full overflow-visible" viewBox="0 0 100 108">
          <defs>
            <linearGradient id="beskapGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#1b4358" />
              <stop offset="100%" stopColor="#091f2c" />
            </linearGradient>
            <linearGradient id="blangkonGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#945a37" />
              <stop offset="100%" stopColor="#4e2b18" />
            </linearGradient>
            <radialGradient id="joniSkinGrad" cx="38%" cy="32%">
              <stop offset="0%" stopColor="#ffe5cc" />
              <stop offset="100%" stopColor="#f0ba8e" />
            </radialGradient>
          </defs>

          <ellipse cx="50" cy="103" rx={isShout ? 18 : 22} ry={isShout ? 3.4 : 4.2} fill="rgba(2, 9, 16, 0.44)" />

          {/* Animated directional beskap arm pointing at the active district */}
          {showPointer && (
            <g
              transform={`translate(50, 76) rotate(${pointingAngle.toFixed(1)})`}
              style={{ transition: 'transform 0.78s cubic-bezier(0.16, 1, 0.3, 1)' }}
            >
              <g className="animate-point-nudge">
                <line
                  x1="56"
                  y1="0"
                  x2="78"
                  y2="0"
                  stroke="#ffd23f"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeDasharray="3 4"
                  opacity="0.72"
                />
                <path
                  d="M 23 -5 L 47 -4.2 L 47 4.2 L 23 5 Z"
                  fill="url(#beskapGrad)"
                  stroke="#071e29"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                />
                <line x1="45" y1="-4.2" x2="45" y2="4.2" stroke="#ffd23f" strokeWidth="2" />
                <path
                  d="M 47 -3.4 L 54 -2.8 C 57.5 -2.4 58.5 -0.8 58.5 0 C 58.5 0.8 57.5 2.4 54 2.8 L 47 3.4 Z"
                  fill="#fbd1a7"
                  stroke="#071e29"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                <circle cx="58.5" cy="0" r="3" fill="#ffd23f" stroke="#071e29" strokeWidth="1.4" />
              </g>
            </g>
          )}

          {/* Compact Chibi Javanese Dark Beskap Torso with Gold Collar & Buttons */}
          <g
            style={{
              transform: `translate(${(lx * 0.9).toFixed(2)}px, ${(ly * 0.6).toFixed(2)}px)`,
              transition: 'transform 0.16s ease-out',
            }}
          >
            <path
              d="M 25 94 Q 50 100 75 94 L 73 101 Q 50 106 27 101 Z"
              fill="#7c4a2d"
              stroke="#ffd23f"
              strokeWidth="1.2"
            />
            <path
              d="M 23 95 C 23 78 32 71 50 71 C 68 71 77 78 77 95 Q 50 100 23 95 Z"
              fill="url(#beskapGrad)"
              stroke="#ffd23f"
              strokeWidth="2.2"
              strokeLinejoin="round"
            />
            <path
              d="M 41 72 L 54 79 L 54 96"
              fill="none"
              stroke="rgba(255, 210, 63, 0.75)"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            <path
              d="M 38 70.5 Q 50 75.5 62 70.5 L 60 76 Q 50 80.5 40 76 Z"
              fill="#0a2330"
              stroke="#ffd23f"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <circle cx="50" cy="81" r="1.7" fill="#ffd23f" />
            <circle cx="50" cy="87" r="1.7" fill="#ffd23f" />
            <circle cx="50" cy="93" r="1.7" fill="#ffd23f" />
          </g>

          {/* Back Mondolan (playful round blangkon knot, parallax-opposite) */}
          <g
            style={{
              transform: `translate(${mondolanShiftX.toFixed(2)}px, ${(ly * 1.4 + (isShout ? -4.5 : 0)).toFixed(2)}px)`,
              transition: 'transform 0.15s ease-out',
            }}
          >
            <ellipse
              cx={52 - lx * 14}
              cy={33}
              rx={8}
              ry={7}
              fill="#5c341d"
              stroke="#ffd23f"
              strokeWidth="1.5"
              opacity={Math.abs(lx) > 0.18 ? 0.94 : 0.55}
            />
          </g>

          {/* Cute Chibi Ears */}
          <g
            style={{
              transform: `translate(${(-lx * 1.4).toFixed(2)}px, ${(ly * 0.9 + headCheerY * 0.7).toFixed(2)}px)`,
              transition: 'transform 0.15s ease-out',
            }}
          >
            <circle cx="20.5" cy="48" r="5.3" fill="#f0ba8e" stroke="#071e29" strokeWidth="2" />
            <circle cx="79.5" cy="48" r="5.3" fill="#f0ba8e" stroke="#071e29" strokeWidth="2" />
          </g>

          {/* Plump Chibi Head Base */}
          <g
            style={{
              transform: `translate(${headShiftX.toFixed(2)}px, ${headShiftY.toFixed(2)}px)`,
              transition: 'transform 0.14s ease-out',
            }}
          >
            <ellipse
              cx="50"
              cy="46.5"
              rx="28.5"
              ry="26.5"
              fill="url(#joniSkinGrad)"
              stroke="#ffd23f"
              strokeWidth="2.6"
            />
          </g>

          {/* Expressive Cuter Face Features (2.5D Parallax Left/Right/Up/Down) */}
          <g
            style={{
              transform: `translate(${faceShiftX.toFixed(2)}px, ${faceShiftY.toFixed(2)}px)`,
              transition: 'transform 0.13s ease-out',
            }}
          >
            {/* Bright Rosy Chibi Cheeks + Blush Lines when talking */}
            <g
              transform={`translate(32.5, 53.5) scale(${blushScale.toFixed(2)}) translate(-32.5, -53.5)`}
              opacity={blushOpacity.toFixed(2)}
            >
              <ellipse cx="32.5" cy="53.5" rx="5.8" ry="3.8" fill="#ff6b81" />
              <line x1="30.5" y1="54.8" x2="32" y2="52.4" stroke="#ffffff" strokeWidth="0.9" strokeLinecap="round" opacity="0.65" />
              <line x1="33.2" y1="54.8" x2="34.7" y2="52.4" stroke="#ffffff" strokeWidth="0.9" strokeLinecap="round" opacity="0.65" />
            </g>
            <g
              transform={`translate(67.5, 53.5) scale(${blushScale.toFixed(2)}) translate(-67.5, -53.5)`}
              opacity={blushOpacity.toFixed(2)}
            >
              <ellipse cx="67.5" cy="53.5" rx="5.8" ry="3.8" fill="#ff6b81" />
              <line x1="65.3" y1="54.8" x2="66.8" y2="52.4" stroke="#ffffff" strokeWidth="0.9" strokeLinecap="round" opacity="0.65" />
              <line x1="68" y1="54.8" x2="69.5" y2="52.4" stroke="#ffffff" strokeWidth="0.9" strokeLinecap="round" opacity="0.65" />
            </g>

            {/* Cartoon sweat drop on temple during shocked scream */}
            {isShout && (
              <path
                d="M 73.5 34.5 C 76.4 39.2 77.2 42.4 74.6 44.2 C 72.2 45.6 69.8 43.4 70.8 40.5 Z"
                fill="#7dd3fc"
                stroke="#071e29"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
            )}

            {/* Voice-Reactive Expressive Eyebrows */}
            <g
              style={{
                transform: `translateY(${eyebrowLift.toFixed(2)}px)`,
                transition: 'transform 0.08s ease-out',
              }}
            >
              <path
                d="M 33.5 38.2 Q 39 35 44.5 37.8"
                fill="none"
                stroke="#3d2112"
                strokeWidth={isShout ? '2.6' : '2.3'}
                strokeLinecap="round"
                transform={`rotate(${(-eyebrowBounce).toFixed(1)} 39 37)`}
              />
              <path
                d="M 55.5 37.8 Q 61 35 66.5 38.2"
                fill="none"
                stroke="#3d2112"
                strokeWidth={isShout ? '2.6' : '2.3'}
                strokeLinecap="round"
                transform={`rotate(${eyebrowBounce.toFixed(1)} 61 37)`}
              />
            </g>

            {/* Wide Bulging Shock Eyes (Shout), Warm Smiling Eyes (Sungkem), or Sparkling Eyes */}
            {isSungkem ? (
              <g>
                <path
                  d="M 33.6 46.8 Q 39 40.8 44.4 46.8"
                  fill="none"
                  stroke="#2d170c"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
                <path
                  d="M 55.6 46.8 Q 61 40.8 66.4 46.8"
                  fill="none"
                  stroke="#2d170c"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              </g>
            ) : isShout ? (
              <g>
                <ellipse
                  cx="38.5"
                  cy="44.8"
                  rx="6.6"
                  ry="7.4"
                  fill="#ffffff"
                  stroke="#071e29"
                  strokeWidth="1.9"
                />
                <ellipse
                  cx="61.5"
                  cy="44.8"
                  rx="6.6"
                  ry="7.4"
                  fill="#ffffff"
                  stroke="#071e29"
                  strokeWidth="1.9"
                />
                {/* Shocked tiny pinpoint pupils */}
                <circle cx="38.5" cy="45.2" r="1.8" fill="#071e29" />
                <circle cx="61.5" cy="45.2" r="1.8" fill="#071e29" />
                <circle cx="40.6" cy="42.4" r="1.3" fill="#ffffff" />
                <circle cx="63.6" cy="42.4" r="1.3" fill="#ffffff" />
              </g>
            ) : (
              <g className="animate-blink">
                <ellipse cx="39" cy="46.2" rx="5.2" ry="5.9" fill="#ffffff" />
                <ellipse cx="61" cy="46.2" rx="5.2" ry="5.9" fill="#ffffff" />
                <g
                  style={{
                    transform: `translate(${pupilShiftX.toFixed(2)}px, ${pupilShiftY.toFixed(2)}px)`,
                    transition: 'transform 0.09s ease-out',
                  }}
                >
                  <circle cx="39" cy="46.6" r="3.4" fill="#071e29" />
                  <circle cx="61" cy="46.6" r="3.4" fill="#071e29" />
                  <circle cx="40.3" cy="44.9" r="1.4" fill="#ffffff" />
                  <circle cx="62.3" cy="44.9" r="1.4" fill="#ffffff" />
                  <circle cx="37.6" cy="48.2" r="0.7" fill="#bae6fd" />
                  <circle cx="59.6" cy="48.2" r="0.7" fill="#bae6fd" />
                  <g opacity={sparkleOpacity.toFixed(2)}>
                    <path
                      d="M 39 42.6 L 39.6 44.2 L 41.2 44.8 L 39.6 45.4 L 39 47 L 38.4 45.4 L 36.8 44.8 L 38.4 44.2 Z"
                      fill="#fffbeb"
                      transform={`translate(39, 44.8) scale(${(sparkleScale * 0.62).toFixed(2)}) translate(-39, -44.8)`}
                    />
                    <path
                      d="M 61 42.6 L 61.6 44.2 L 63.2 44.8 L 61.6 45.4 L 61 47 L 60.4 45.4 L 58.8 44.8 L 60.4 44.2 Z"
                      fill="#fffbeb"
                      transform={`translate(61, 44.8) scale(${(sparkleScale * 0.62).toFixed(2)}) translate(-61, -44.8)`}
                    />
                  </g>
                </g>
              </g>
            )}

            {/* Cute tiny button nose */}
            <path
              d="M 48.8 50.8 Q 50 52.8 51.4 51.6"
              fill="none"
              stroke="#c98b5b"
              strokeWidth="1.6"
              strokeLinecap="round"
            />

            {/* Giant Screaming Mouth (Shout) OR Amplitude-Synced Mouth */}
            {isShout ? (
              <g>
                <ellipse
                  cx="50"
                  cy="61.2"
                  rx={shoutMouthRx.toFixed(2)}
                  ry={shoutMouthRy.toFixed(2)}
                  fill="#071e29"
                  stroke="#071e29"
                  strokeWidth="2.2"
                />
                {/* Upper cartoon teeth rim */}
                <path
                  d={`M ${(50 - shoutMouthRx * 0.68).toFixed(2)} ${(61.2 - shoutMouthRy * 0.56).toFixed(2)} Q 50 ${(61.2 - shoutMouthRy * 0.88).toFixed(2)} ${(50 + shoutMouthRx * 0.68).toFixed(2)} ${(61.2 - shoutMouthRy * 0.56).toFixed(2)} L ${(50 + shoutMouthRx * 0.52).toFixed(2)} ${(61.2 - shoutMouthRy * 0.34).toFixed(2)} L ${(50 - shoutMouthRx * 0.52).toFixed(2)} ${(61.2 - shoutMouthRy * 0.34).toFixed(2)} Z`}
                  fill="#ffffff"
                />
                {/* Coral screaming tongue */}
                <ellipse
                  cx="50"
                  cy={(61.2 + shoutMouthRy * 0.42).toFixed(2)}
                  rx={(shoutMouthRx * 0.56).toFixed(2)}
                  ry={(shoutMouthRy * 0.36).toFixed(2)}
                  fill="#ff6b81"
                />
              </g>
            ) : (
              <path
                className={talking && amp > 0.04 ? 'animate-talk' : ''}
                d={`M ${(42.2 - mouthWidthOffset).toFixed(2)} 56.2 Q 50 ${mouthDrop.toFixed(2)} ${(57.8 + mouthWidthOffset).toFixed(2)} 56.2${
                  amp > 0.14 ? ' Q 50 55.2 ' + (42.2 - mouthWidthOffset).toFixed(2) + ' 56.2 Z' : ''
                }`}
                fill={amp > 0.14 ? '#071e29' : 'none'}
                stroke="#071e29"
                strokeWidth="2.3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </g>

          {/* Playfully Tilted Central Javanese Blangkon (Pops up in shock!) */}
          <g
            style={{
              transform: `translate(${blangkonShiftX.toFixed(2)}px, ${blangkonShiftY.toFixed(2)}px) rotate(${blangkonTilt.toFixed(2)}deg)`,
              transformOrigin: '50px 35px',
              transition: 'transform 0.14s ease-out',
            }}
          >
            <path
              d="M 20.5 35.5 C 19.5 16 33 9.5 50 9.5 C 67 9.5 80.5 16 79.5 35.5 Q 50 28 20.5 35.5 Z"
              fill="url(#blangkonGrad)"
              stroke="#ffd23f"
              strokeWidth="2"
              strokeLinejoin="round"
            />
            <path
              d="M 35 21.5 L 39 17.5 L 43 21.5 L 39 25.5 Z M 46 19 L 50 15 L 54 19 L 50 23 Z M 57 21.5 L 61 17.5 L 65 21.5 L 61 25.5 Z"
              fill="rgba(255, 210, 63, 0.32)"
            />
            <path
              d="M 20.5 34.5 Q 50 26.5 79.5 34.5 L 78.2 39.2 Q 50 32 21.8 39.2 Z"
              fill="#63361e"
              stroke="#ffd23f"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
            <path
              d="M 25 33 Q 50 27.2 75 33"
              fill="none"
              stroke="rgba(255, 210, 63, 0.55)"
              strokeWidth="1"
            />
            <circle cx="50" cy="30.8" r="2.4" fill="#ffd23f" stroke="#4e2b18" strokeWidth="0.9" />
          </g>

          {/* Crisp Comic Shock Starburst Lines + "?!" above head (zero radial glow) */}
          {isShout ? (
            <g>
              <line x1="15" y1="22" x2="7" y2="14" stroke="#ffd23f" strokeWidth="2.5" strokeLinecap="round" />
              <line x1="21" y1="12" x2="17" y2="3" stroke="#ff5a5f" strokeWidth="2.3" strokeLinecap="round" />
              <line x1="85" y1="22" x2="93" y2="14" stroke="#ffd23f" strokeWidth="2.5" strokeLinecap="round" />
              <line x1="79" y1="12" x2="83" y2="3" stroke="#ff5a5f" strokeWidth="2.3" strokeLinecap="round" />
              <text
                x="88"
                y="6"
                fontSize="16"
                fontWeight="900"
                textAnchor="middle"
                fill="#ff5a5f"
                stroke="#071e29"
                strokeWidth="3.2"
                paintOrder="stroke"
              >
                ?!
              </text>
            </g>
          ) : (
            <>
              <text x="84" y="17" fontSize="12" textAnchor="middle" fill="#ffd23f">
                ✦
              </text>
              <text x="16" y="22" fontSize="9.5" textAnchor="middle" fill="#bae6fd" opacity="0.78">
                ✦
              </text>
            </>
          )}

          {/* Heboh Hands-on-Cheeks Shock Beskap Arms (😱) */}
          {isShout && (
            <g>
              {/* Left raised beskap sleeve */}
              <path
                d="M 23.5 85.5 C 12.5 79 11 66 17.5 56.5 L 25 60 C 21 67 22.5 74.5 28 77.5 Z"
                fill="url(#beskapGrad)"
                stroke="#071e29"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              {/* Right raised beskap sleeve */}
              <path
                d="M 76.5 85.5 C 87.5 79 89 66 82.5 56.5 L 75 60 C 79 67 77.5 74.5 72 77.5 Z"
                fill="url(#beskapGrad)"
                stroke="#071e29"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              {/* Gold Beskap Cuffs */}
              <line x1="17.5" y1="56.5" x2="25" y2="60" stroke="#ffd23f" strokeWidth="2.2" strokeLinecap="round" />
              <line x1="82.5" y1="56.5" x2="75" y2="60" stroke="#ffd23f" strokeWidth="2.2" strokeLinecap="round" />
              {/* Open Shocked Palms Framing Cheeks */}
              <path
                d="M 18.2 57.5 C 15.8 51.5 17.8 45.2 21.8 45.4 C 24.4 45.5 26 49 25.6 54.5 L 24.2 58.6 Z"
                fill="#ffe0c2"
                stroke="#071e29"
                strokeWidth="1.9"
                strokeLinejoin="round"
              />
              <path
                d="M 81.8 57.5 C 84.2 51.5 82.2 45.2 78.2 45.4 C 75.6 45.5 74 49 74.4 54.5 L 75.8 58.6 Z"
                fill="#ffe0c2"
                stroke="#071e29"
                strokeWidth="1.9"
                strokeLinejoin="round"
              />
            </g>
          )}

          {/* Javanese Sungkem Sleeves & Pressed Sembah Palms in Front of Chest */}
          {isSungkem && (
            <g>
              <path
                d="M 22.5 83.5 Q 28 93.5 44.5 86.5 L 46.2 79.2 Q 33.5 82.5 26 75.5 Z"
                fill="url(#beskapGrad)"
                stroke="#071e29"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <path
                d="M 77.5 83.5 Q 72 93.5 55.5 86.5 L 53.8 79.2 Q 66.5 82.5 74 75.5 Z"
                fill="url(#beskapGrad)"
                stroke="#071e29"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <line x1="44.2" y1="86.5" x2="46.2" y2="79.2" stroke="#ffd23f" strokeWidth="2.1" strokeLinecap="round" />
              <line x1="55.8" y1="86.5" x2="53.8" y2="79.2" stroke="#ffd23f" strokeWidth="2.1" strokeLinecap="round" />
              <path
                d="M 50 65.5 C 46.2 67.2 44.2 74.5 45.2 83.2 L 50 86.2 L 54.8 83.2 C 55.8 74.5 53.8 67.2 50 65.5 Z"
                fill="#ffe0c2"
                stroke="#071e29"
                strokeWidth="1.9"
                strokeLinejoin="round"
              />
              <line x1="50" y1="66.6" x2="50" y2="85.2" stroke="#c98b5b" strokeWidth="1.25" strokeLinecap="round" />
            </g>
          )}
        </svg>
      </div>
    </div>
  );
});
