import { Fragment } from 'react';
import { presentOrderStatus } from '../../services/orderStatus';

type Props = { lang: 'ar' | 'en'; shipment?: unknown; shipments?: unknown };
function dispatchTime(row: Record<string, unknown>): number {
  const value = row.shippedAt ?? row.pickedUpAt;
  const stamp = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(stamp) ? stamp : Number.MAX_SAFE_INTEGER;
}

export default function OrderShipments({ lang, shipment, shipments }: Props) {
  const ar = lang === 'ar';
  const parcels = (
    Array.isArray(shipments) && shipments.length ? shipments.slice(0, 50) : [shipment]
  )
    .filter(
      (row): row is Record<string, unknown> =>
        Boolean(row) && typeof row === 'object' && !Array.isArray(row),
    )
    .filter((row) => presentOrderStatus('shipment', row.status, lang).known)
    // The API returns most recently updated first. Number the parcels by dispatch.
    .sort((a, b) => dispatchTime(a) - dispatchTime(b));
  return (
    <>
      {parcels.map((row, i) => {
        const status = presentOrderStatus('shipment', row.status, lang);
        const tracking = typeof row.trackingNumber === 'string' ? row.trackingNumber : '';
        const date =
          typeof row.updatedAt === 'string' && Number.isFinite(Date.parse(row.updatedAt))
            ? new Date(row.updatedAt)
            : null;
        return (
          <Fragment key={tracking + '-' + i}>
            <div>
              <dt>
                {parcels.length > 1
                  ? (ar ? 'الشحنة' : 'Shipment') + ' ' + (i + 1)
                  : ar
                    ? 'حالة الشحن'
                    : 'Shipping status'}
              </dt>
              <dd>
                {status.label}
                {typeof row.carrier === 'string' && row.carrier && (
                  <>
                    {' '}
                    · <bdi>{row.carrier}</bdi>
                  </>
                )}
                {date && (
                  <>
                    {' '}
                    ·{' '}
                    <time dateTime={date.toISOString()}>
                      {date.toLocaleString(ar ? 'ar-LY' : 'en')}
                    </time>
                  </>
                )}
              </dd>
            </div>
            {tracking && (
              <div>
                <dt>
                  {ar ? 'رقم تتبع الشحنة' : 'Tracking number'}
                  {parcels.length > 1 ? ' ' + (i + 1) : ''}
                </dt>
                <dd>
                  <bdi dir="ltr">{tracking}</bdi>
                </dd>
              </div>
            )}
          </Fragment>
        );
      })}
    </>
  );
}
