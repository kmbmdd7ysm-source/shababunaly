import { Fragment } from 'react';
import { presentOrderStatus } from '../../services/orderStatus';

type Props = { lang: 'ar' | 'en'; shipment?: unknown; shipments?: unknown };
export default function OrderShipments({ lang, shipment, shipments }: Props) {
  const ar = lang === 'ar';
  const parcels = (
    Array.isArray(shipments) && shipments.length ? shipments.slice(0, 50) : [shipment]
  )
    .filter(
      (row): row is Record<string, unknown> =>
        Boolean(row) && typeof row === 'object' && !Array.isArray(row),
    )
    .filter((row) => presentOrderStatus('shipment', row.status, lang).known);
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
