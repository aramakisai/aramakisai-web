import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  PrimaryNavCard,
  PrimaryNavGrid,
  PRIMARY_NAV_DESTINATIONS,
  type PrimaryNavDestination,
} from './primary-nav-card';
import tailwindConfig from '../../tailwind.config';

const THEME_COLORS = tailwindConfig.theme?.extend?.colors as Record<
  string,
  string
>;

const EXPECTED: Record<
  PrimaryNavDestination,
  { href: string; label: string; icon: string; color: string }
> = {
  exhibitions: {
    href: '/exhibitions',
    label: '企画一覧',
    icon: 'festival',
    color: 'primary',
  },
  map: { href: '/map', label: '構内マップ', icon: 'map', color: 'secondary' },
  timetable: {
    href: '/timetable',
    label: 'タイムテーブル',
    icon: 'calendar_clock',
    color: 'info',
  },
};

describe('PrimaryNavCard', () => {
  it('lists all 3 destinations', () => {
    expect(PRIMARY_NAV_DESTINATIONS).toEqual([
      'exhibitions',
      'map',
      'timetable',
    ]);
  });

  it.each(PRIMARY_NAV_DESTINATIONS)(
    'renders the %s destination link, label and icon',
    (destination) => {
      const expected = EXPECTED[destination];
      render(<PrimaryNavCard destination={destination} />);

      const link = screen.getByRole('link', { name: expected.label });
      expect(link).toHaveAttribute('href', expected.href);
      expect(
        screen.getByTestId(`icon-${expected.icon.replace(/_/g, '-')}`),
      ).toBeInTheDocument();
    },
  );

  it.each(PRIMARY_NAV_DESTINATIONS)(
    'sizes the %s card 160x160 on PC / fluid square on SP with a 12px radius, 2px border and background fill',
    (destination) => {
      const expected = EXPECTED[destination];
      render(<PrimaryNavCard destination={destination} />);

      const link = screen.getByRole('link', { name: expected.label });
      expect(link).toHaveClass(
        'w-full',
        'aspect-square',
        'px-0',
        'py-2',
        'lg:aspect-auto',
        'lg:p-5',
        'lg:w-[160px]',
        'lg:h-[160px]',
        'rounded-xl',
        'border-2',
        'bg-white',
        'hover-card-shadow',
      );
      expect(link.style.backgroundImage).toBe('');
    },
  );

  it.each(PRIMARY_NAV_DESTINATIONS)(
    'sizes the %s icon 72px on PC / 40px on SP',
    (destination) => {
      const expected = EXPECTED[destination];
      render(<PrimaryNavCard destination={destination} />);

      expect(
        screen.getByTestId(`icon-${expected.icon.replace(/_/g, '-')}`),
      ).toHaveClass('text-[40px]!', 'lg:text-[72px]!');
      expect(screen.getByText(expected.label)).toHaveClass(
        'text-[12px]',
        'min-[360px]:text-[13px]',
        'lg:text-[16px]',
      );
    },
  );

  it.each(PRIMARY_NAV_DESTINATIONS)(
    'colors the %s border and icon with the same token',
    (destination) => {
      const expected = EXPECTED[destination];
      render(<PrimaryNavCard destination={destination} />);

      const link = screen.getByRole('link', { name: expected.label });
      const icon = screen.getByTestId(
        `icon-${expected.icon.replace(/_/g, '-')}`,
      );
      expect(link).toHaveClass('border-current');
      expect(link).toHaveStyle({ color: THEME_COLORS[expected.color] });
      // アイコンは自前の色を持たず、リンクの色を継ぐ
      expect(icon.className).not.toMatch(/\btext-(?!\[)/);
    },
  );
});

describe('PrimaryNavGrid', () => {
  it('renders all 3 destinations as a 3 columns row', () => {
    const { container } = render(<PrimaryNavGrid />);

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(3);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/exhibitions',
      '/map',
      '/timetable',
    ]);

    expect(container.firstChild).toHaveClass(
      'mx-auto',
      'max-w-[358px]',
      'lg:max-w-none',
      'grid',
      'grid-cols-3',
      'gap-2',
      'lg:flex',
      'lg:justify-center',
      'lg:gap-10',
    );
  });
});
