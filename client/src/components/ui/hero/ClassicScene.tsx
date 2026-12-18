import { useId } from 'react';

interface SceneProps {
  src: string;
  streams?: readonly string[];
  lightRibbons?: readonly string[];
  focus: readonly [number, number];
}

const scenes = {
  horizon: {
    src: '/assets/resource-cards/mcp-flow-wallpaper.webp',
    focus: [1650, 350],
    lightRibbons: [
      'M560 524C860 558 1040 432 1265 403S1615 478 1900 380',
      'M1025 349C1175 288 1310 278 1500 309S1840 369 2190 244',
    ],
  },
  atlas: {
    src: '/assets/resource-cards/ontology-flow-wallpaper.webp',
    focus: [1770, 350],
    lightRibbons: [
      'M390 510C740 570 930 462 1190 390S1500 310 1750 365',
      'M1080 315C1300 222 1490 354 1740 334S2040 285 2210 381',
    ],
  },
  compute: {
    src: '/assets/resource-cards/api-flow-wallpaper.webp',
    focus: [1530, 395],
    streams: [
      'M920 510C1160 545 1300 480 1510 395',
      'M1510 395C1670 330 1740 260 1925 240',
      'M1510 395C1720 400 1870 440 2110 480',
    ],
  },
  laboratory: {
    src: '/assets/resource-cards/rateweave-flow-wallpaper.webp',
    focus: [1530, 360],
    streams: [
      'M-80 650C320 550 680 630 1030 540S1390 470 1610 460',
      'M1090 430C1260 360 1420 345 1580 365',
      'M1610 385C1770 325 1930 330 2220 285',
    ],
  },
  tasks: {
    src: '/assets/automations/ribbon-wallpaper.webp',
    focus: [1460, 355],
    lightRibbons: ['M1000 372C1105 480 1350 553 1590 524S1900 457 1980 384'],
  },
  forecast: {
    src: '/assets/brand/agent-studio-sci-fi.png',
    focus: [1457, 305],
    streams: [
      'M1100 276 C1158 282 1166 342 1260 340',
      'M1005 466 C1050 466 1070 447 1094 434 C1127 414 1161 403 1205 405',
      'M1650 321 C1708 322 1715 276 1775 266 C1803 260 1818 244 1840 240',
      'M1695 398 C1757 394 1777 410 1810 445 C1825 461 1841 470 1860 470',
    ],
  },
} as const;

export type SceneName = keyof typeof scenes;

export default function ClassicScene({ scene }: { scene: SceneName }) {
  const { src, streams, lightRibbons, focus }: SceneProps = scenes[scene];
  const glow = `hero-scene-${useId().replace(/:/g, '')}`;
  const ribbon = `${glow}-ribbon`;
  const sweep = `${glow}-sweep`;
  return (
    <div className="rate-wallpaper-stage rate-classic-stage" aria-hidden="true">
      <div className="rate-wallpaper-frame">
        <img src={src} alt="" draggable={false} />
        <svg
          className="rate-classic-streams"
          viewBox="0 0 2172 724"
          preserveAspectRatio="xMidYMid slice"
          fill="none"
        >
          <defs>
            <radialGradient id={glow}>
              <stop stopColor="#efffff" stopOpacity=".24" />
              <stop offset=".5" stopColor="#a6f6ff" stopOpacity=".12" />
              <stop offset="1" stopColor="#a6f6ff" stopOpacity="0" />
            </radialGradient>
            {lightRibbons && (
              <>
                <linearGradient id={ribbon}>
                  <stop stopColor="#adf7ff" stopOpacity="0" />
                  <stop offset=".18" stopColor="#ddfcff" />
                  <stop offset=".82" stopColor="#f0ffff" />
                  <stop offset="1" stopColor="#adf7ff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={sweep}>
                  <stop stopColor="#fff" stopOpacity="0" />
                  <stop offset=".28" stopColor="#fff" stopOpacity=".36" />
                  <stop offset=".64" stopColor="#fff" />
                  <stop offset=".8" stopColor="#fff" stopOpacity=".62" />
                  <stop offset="1" stopColor="#fff" stopOpacity="0" />
                </linearGradient>
                {lightRibbons.map((path, index) => (
                  <mask
                    key={path}
                    id={`${sweep}-${index}`}
                    className="rate-wallpaper-sweep-mask"
                    maskUnits="userSpaceOnUse"
                    x="0"
                    y="0"
                    width="2172"
                    height="724"
                  >
                    <rect
                      className="rate-wallpaper-sweep"
                      width="940"
                      height="724"
                      fill={`url(#${sweep})`}
                    />
                  </mask>
                ))}
              </>
            )}
          </defs>
          <ellipse
            className="rate-wallpaper-aura"
            cx={focus[0]}
            cy={focus[1]}
            rx="250"
            ry="170"
            fill={`url(#${glow})`}
          />
          {streams?.map((path, index) => (
            <path
              key={path}
              className="rate-wallpaper-stream"
              d={path}
              pathLength="1"
              style={{
                animationDelay: `${index * -1.15}s`,
                animationDuration: `${4.5 + index * 0.6}s`,
              }}
            />
          ))}
          {lightRibbons?.map((path, index) => (
            <g key={path} mask={`url(#${sweep}-${index})`} stroke={`url(#${ribbon})`}>
              <path className="rate-wallpaper-ribbon-halo" d={path} />
              <path className="rate-wallpaper-ribbon-light" d={path} />
            </g>
          ))}
        </svg>
      </div>
      <div className="rate-wallpaper-copy-light" />
    </div>
  );
}
