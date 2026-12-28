import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { SectionHeading } from '@/components/section-heading';
import { cms } from '@/lib/cms';
import { getSiteMetadata } from '@/lib/site-metadata';
import { buildPageMetadata } from '@/lib/page-metadata';
import { ROUTE_METADATA } from '@/lib/route-metadata';
import { buildBreadcrumbJsonLd } from '@/lib/structured-data';
import { env } from '@/env';

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSiteMetadata();
  const route = ROUTE_METADATA['/parking'];

  return buildPageMetadata({
    site,
    title: route.title,
    description: route.description,
    path: '/parking',
    ogType: 'website',
    imageCandidates: [],
  });
}

export default async function ParkingPage() {
  const result = await cms.findMany('parking_lots', {
    sort: ['_order'],
    limit: 0,
    depth: 0,
    // join フィールド (camera) の計算を避ける
    select: { name: true, _order: true },
  });

  const breadcrumb = buildBreadcrumbJsonLd(
    [
      { name: 'トップ', path: '/' },
      { name: '駐車場空き情報', path: '/parking' },
    ],
    env.NEXT_PUBLIC_SITE_URL,
  );

  return (
    <div className="mx-auto max-w-[1440px] px-4 pt-4 pb-12 lg:px-20 lg:pt-12 lg:pb-20">
      <JsonLd data={breadcrumb} />
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-4">
          <SectionHeading level="h1" className="mb-0! text-center">
            駐車場空き情報
          </SectionHeading>
          <div className="lg:pl-4">
            {!result.ok && (
              <p className="flex items-center gap-1 text-sm leading-[1.4] text-text">
                <span
                  aria-hidden="true"
                  className="material-symbols-sharp text-base leading-4 text-warning"
                >
                  sync_problem
                </span>
                最新の情報を取得できません
              </p>
            )}
          </div>
        </div>
        {result.ok &&
          (result.value.docs.length === 0 ? (
            <p className="p-4 text-sm leading-[1.4] text-gray-600">
              駐車場の情報はありません
            </p>
          ) : (
            // SP はページの px-4 を打ち消し、行の罫線を画面幅いっぱいにする
            <ul className="-mx-4 lg:mx-0">
              {result.value.docs.map((lot) => (
                <li
                  key={lot.id}
                  className="flex items-center gap-4 border-b border-gray-200 p-4"
                >
                  <div className="flex h-8 w-16 shrink-0 items-center justify-center rounded-sm bg-gray-200 text-sm leading-[1.4] font-bold text-gray-600">
                    非公開
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <p className="text-base leading-[1.6] font-bold text-text">
                      {lot.name}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          ))}
      </div>
    </div>
  );
}
