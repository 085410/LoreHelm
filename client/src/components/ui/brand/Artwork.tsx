import {
  Bot,
  Cable,
  Code2,
  FileCheck2,
  GitBranch,
  Layers3,
  ShieldCheck,
  Workflow,
} from 'lucide-react';

export default function Artwork({
  mode = 'workflow',
}: {
  mode?: 'rateweave' | 'workflow' | 'mcp';
}) {
  const types = {
    rateweave: [Layers3, Bot, Cable, ShieldCheck],
    mcp: [ShieldCheck, Cable, Cable, FileCheck2],
    workflow: [Code2, GitBranch, Workflow, FileCheck2],
  };
  const Icons = types[mode];
  return (
    <div className={`rate-artwork rate-artwork-${mode}`} aria-hidden="true">
      <svg viewBox="0 0 360 160" fill="none" className="rate-artwork-lines">
        <path
          className="rate-artwork-track"
          d="M58 80H112C136 80 126 36 156 36H208C240 36 224 80 280 80M112 80C136 80 126 124 156 124H208C240 124 224 80 280 80"
        />
        <path
          className="rate-artwork-flow"
          d="M58 80H112C136 80 126 36 156 36H208C240 36 224 80 280 80M112 80C136 80 126 124 156 124H208C240 124 224 80 280 80"
        />
        <circle cx="112" cy="80" r="4" fill="currentColor" />
      </svg>
      {Icons.map((Icon, index) => (
        <span key={index} className={`rate-artwork-node rate-artwork-node-${index}`}>
          <Icon strokeWidth={1.7} />
        </span>
      ))}
      <span className="rate-artwork-dot" />
    </div>
  );
}
