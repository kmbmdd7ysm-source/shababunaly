type Card = Record<string, unknown>;
export function usSize(card: Card | null | undefined, eu: string) {
  const chart = card?.usSizes;
  if (!chart || typeof chart !== 'object' || !Object.hasOwn(chart, eu)) return;
  const value = (chart as Record<string, unknown>)[eu];
  return typeof value === 'string' ? value : undefined;
}

export default function ShoeSize({ eu, us }: { eu: string; us: string | undefined }) {
  return us ? (
    <bdi dir="ltr">
      EU {eu}
      <br />
      <small>US {us}</small>
    </bdi>
  ) : (
    <>{eu}</>
  );
}
