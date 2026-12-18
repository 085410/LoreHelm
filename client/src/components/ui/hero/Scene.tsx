import { useAppearance } from '~/appearance';
import ClassicScene, { type SceneName } from './ClassicScene';

export default function Scene({ scene }: { scene: SceneName }) {
  const appearance = useAppearance();
  if (appearance === 'qinglan') return <ClassicScene scene={scene} />;

  return (
    <div className="rate-wallpaper-stage" aria-hidden="true">
      <img
        className="rate-wallpaper-panorama"
        src={`/assets/atmosphere/${scene}.webp`}
        alt=""
        width={1728}
        height={576}
        draggable={false}
      />
    </div>
  );
}
