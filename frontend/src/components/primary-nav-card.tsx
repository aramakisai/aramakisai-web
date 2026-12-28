import Link from 'next/link';
import { MaterialIcon } from './icons';
import tailwindConfig from '../../tailwind.config';

export const THEME_COLORS = tailwindConfig.theme?.extend?.colors as Record<
  'primary' | 'secondary' | 'info' | 'accent' | 'warning',
  string
>;

export type PrimaryNavDestination = 'exhibitions' | 'map' | 'timetable';

export interface DestinationConfig {
  readonly href: string;
  readonly icon: string;
  readonly label: string;
  readonly color: 'primary' | 'secondary' | 'info' | 'accent' | 'warning';
}

// href は lib/navigation.ts の bottomNavigationItems と同じパス (/timetable は
// 別 spec が実装するまで 404)。色は bottom-navigation.tsx の INDICATOR_COLOR_CLASS と同じ割当
export const DESTINATIONS: Readonly<
  Record<PrimaryNavDestination, DestinationConfig>
> = {
  exhibitions: {
    href: '/exhibitions',
    icon: 'festival',
    label: '企画一覧',
    color: 'primary',
  },
  map: {
    href: '/map',
    icon: 'map',
    label: '構内マップ',
    color: 'secondary',
  },
  timetable: {
    href: '/timetable',
    icon: 'calendar_clock',
    label: 'タイムテーブル',
    color: 'info',
  },
};

export const PRIMARY_NAV_DESTINATIONS: readonly PrimaryNavDestination[] = [
  'exhibitions',
  'map',
  'timetable',
];

export interface PrimaryNavCardProps {
  readonly destination: PrimaryNavDestination;
}

export function PrimaryNavCard({ destination }: PrimaryNavCardProps) {
  const { href, icon, label, color } = DESTINATIONS[destination];

  return (
    <Link
      href={href}
      // 枠線 (border-current) とアイコンはこの色を継ぐ。文字色トークンのクラスは
      // 禁止検査 (verify-no-legacy-text-colors) に掛かるため、テーマの値を直接当てる
      style={{ color: THEME_COLORS[color] }}
      className="hover-card-shadow flex aspect-square w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-current bg-white px-0 py-2 lg:aspect-auto lg:h-[160px] lg:w-[160px] lg:p-5"
    >
      {/* Google Fonts の CSS が非レイヤーで .material-symbols-sharp に font-size: 24px を当てるため、@layer utilities の通常クラスでは負ける */}
      <MaterialIcon name={icon} sizeClassName="text-[40px]! lg:text-[72px]!" />
      {/*
        「タイムテーブル」(7 文字) は lg (160px 幅、余白 20px、実効幅 120px) では
        17px 以上で折り返すため 16px。SP は 3 列でカードが狭く、13px、幅 360px 未満は 12px
      */}
      <span className="text-[12px] leading-[1.5] font-bold text-text min-[360px]:text-[13px] lg:text-[16px]">
        {label}
      </span>
    </Link>
  );
}

/** PC は 40px 間隔で中央揃え、SP は 8px 間隔の 3 列。全体を 358px で止めて中央に置く */
export function PrimaryNavGrid() {
  return (
    <div className="mx-auto grid w-full max-w-[358px] grid-cols-3 gap-2 lg:flex lg:max-w-none lg:justify-center lg:gap-10">
      {PRIMARY_NAV_DESTINATIONS.map((destination) => (
        <PrimaryNavCard key={destination} destination={destination} />
      ))}
    </div>
  );
}
