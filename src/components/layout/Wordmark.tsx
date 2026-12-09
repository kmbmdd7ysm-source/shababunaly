import type { ReactElement } from 'react';

type Props = {
  src: string;
  width: number;
  height: number;
  className?: string;
};

// The WebP variants decode to the same pixels as the supplied PNG artwork.
export default function Wordmark({ src, width, height, className }: Props): ReactElement {
  return (
    <picture>
      <source type="image/webp" srcSet={src.replace(/\.png$/, '.lossless.webp')} />
      <img className={className} src={src} alt="" width={width} height={height} />
    </picture>
  );
}
