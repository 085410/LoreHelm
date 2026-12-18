import { memo } from 'react';
import { splitPollutants } from '~/utils/pollutants';

export default memo(function PollutantText({ children }: { children: string }) {
  return (
    <>
      {splitPollutants(children).map((part, index) =>
        part.subscript ? (
          <sub key={index} className="lorehelm-pollutant-subscript">
            {part.text}
          </sub>
        ) : (
          part.text
        ),
      )}
    </>
  );
});
