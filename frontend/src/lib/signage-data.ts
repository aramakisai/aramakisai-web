import type {
  LostItem,
  SignageGroup,
  SignageSetting,
  SignageSlide as CmsSignageSlide,
  Telop,
} from '@/cms-types';
import { getCampusMapAreas, getCampusMapPoints } from './campus-map';
import { cms, type CmsResult } from './cms';
import { toAttachment, toMediaId } from './cms-media';
import { toEventDays } from './event-day';
import type {
  SignageLostItem,
  SignageSlide,
  SignageSnapshot,
  SignageSponsor,
  SignageTelopItem,
  SponsorTier,
} from './signage';
import type { SignagePinState } from './signage-pin';
import type { SignageQuakeStage } from './signage-quake';
import { trialShiftMs } from './signage-trial';
import { getSponsors, mergeSponsorLogos } from './sponsors';
import { TIMETABLE_SLOT_SELECT, toTimetable } from './timetable';

export const SIGNAGE_TTL_SECONDS = 15;
// limit を省くと Payload 既定の 10 件で切れる
const ALL = { limit: 0 } as const;
// _order は Payload の orderable が持つ fractional index。昇順の取得順がそのまま並び順
const ORDERED = { ...ALL, sort: ['_order'] } as const;
const TIERS: readonly string[] = ['planA', 'planB', 'planC', 'planD'];

// CMS の種別 parking は選べるが、サイネージには対応する画面が無い
type ShownSlide = CmsSignageSlide & {
  kind: Exclude<CmsSignageSlide['kind'], 'parking'>;
};

function isShown<T extends { readonly kind: CmsSignageSlide['kind'] }>(
  doc: T,
): doc is T & { kind: ShownSlide['kind'] } {
  return doc.kind !== 'parking';
}

function toSlide(doc: ShownSlide): SignageSlide {
  const base = {
    id: doc.id,
    durationSec: doc.duration_seconds,
  };
  switch (doc.kind) {
    case 'image':
      return { ...base, kind: 'image', image: toAttachment(doc.image) };
    case 'layout':
      return {
        ...base,
        kind: 'layout',
        layout: doc.layout ?? 'title',
        tone: doc.tone ?? 'normal',
        animated: doc.animated ?? false,
        title: doc.title,
        subtext: doc.subtext ?? null,
        content1Html: doc.content1_html ?? '',
        content2Html: doc.content2_html ?? '',
      };
    default:
      return { ...base, kind: doc.kind };
  }
}

const QUAKE_STAGES: readonly SignageQuakeStage[] = [
  'warning',
  'calm',
  'evacuate',
  'cancelled',
];

const NO_QUAKE_SLIDES: SignageSnapshot['quakeSlides'] = {
  warning: null,
  calm: null,
  evacuate: null,
  cancelled: null,
};

function toQuakeSlides(
  group: SignageGroup | undefined,
): SignageSnapshot['quakeSlides'] {
  if (!group) return NO_QUAKE_SLIDES;
  const out = { ...NO_QUAKE_SLIDES } as Record<
    SignageQuakeStage,
    SignageSlide | null
  >;
  for (const stage of QUAKE_STAGES) {
    const ref = group.quake_slides?.[stage];
    // 展開されていない参照(ID)は enabled を判定できないので使わない
    if (typeof ref === 'object' && ref !== null && ref.enabled && isShown(ref))
      out[stage] = toSlide(ref);
  }
  return out;
}

function pinnedSlideId(ref: SignageSetting['pinned_slide']): number | null {
  return typeof ref === 'object' && ref !== null ? ref.id : (ref ?? null);
}

function toTelop(doc: Telop): SignageTelopItem {
  return {
    id: doc.id,
    audience: doc.audience,
    target: doc.target,
    body: doc.body,
  };
}

function toLostItem(doc: LostItem): SignageLostItem {
  return {
    id: doc.id,
    name: doc.name,
    foundPlace: doc.found_place,
    foundAt: doc.found_at,
    photoId: toMediaId(doc.photo),
    photo: toAttachment(doc.photo),
  };
}

export async function getSignageSnapshot({
  version,
}: { readonly version?: number } = {}): Promise<CmsResult<SignageSnapshot>> {
  const OPTIONS = { ttlSeconds: SIGNAGE_TTL_SECONDS, version };
  const metaPromise = cms.findGlobal('site_settings', {}, OPTIONS);
  const [
    meta,
    settings,
    slides,
    telops,
    lostItems,
    stages,
    slots,
    sponsors,
    quakeGroup,
    campusAreas,
    campusPoints,
  ] = await Promise.all([
    metaPromise,
    cms.findGlobal('signage_settings', { depth: 0 }, OPTIONS),
    cms.findMany(
      'signage_slides',
      { ...ORDERED, depth: 1, joins: { groups: false } },
      OPTIONS,
    ),
    cms.findMany('telops', ORDERED, OPTIONS),
    cms.findMany('lost_items', { ...ALL, depth: 1 }, OPTIONS),
    cms.findMany('stages', { ...ALL, depth: 0 }, OPTIONS),
    cms.findMany(
      'performance_slots',
      { ...ALL, depth: 1, select: TIMETABLE_SLOT_SELECT },
      OPTIONS,
    ),
    getSponsors(OPTIONS),
    cms.findMany(
      'signage_groups',
      {
        where: { is_quake: { equals: true } },
        depth: 1,
        limit: 1,
        pagination: false,
      },
      OPTIONS,
    ),
    getCampusMapAreas(),
    getCampusMapPoints(),
  ]);
  if (!meta.ok) return meta;
  if (!settings.ok) return settings;
  if (!slides.ok) return slides;
  if (!telops.ok) return telops;
  if (!lostItems.ok) return lostItems;
  if (!stages.ok) return stages;
  if (!slots.ok) return slots;
  if (!sponsors.ok) return { ok: false, error: { kind: 'network', status: 0 } };

  // 速報グループの取得失敗は全段階を既定の文言にするだけで、スナップショット全体は失敗させない
  const quake = quakeGroup?.ok ? quakeGroup.value.docs[0] : undefined;
  const quakeSlideIds = new Set(
    (quake?.slides ?? []).map((r) => (typeof r === 'object' ? r.id : r)),
  );

  const sponsorItems: SignageSponsor[] = mergeSponsorLogos(sponsors.value).map(
    (s) => ({
      id: s.id,
      name: s.name,
      logoId: s.logoId,
      logo: s.logo,
      tier: TIERS.includes(s.tier ?? '') ? (s.tier as SponsorTier) : null,
    }),
  );

  const serverNow = new Date().toISOString();
  return {
    ok: true,
    value: {
      fetchedAt: new Date().toISOString(),
      serverNow,
      trialShiftMs: trialShiftMs(
        settings.value.trial_run,
        (meta.value.event_days ?? []).map((d) => d.start_at),
        serverNow,
      ),
      pinnedSlideId: pinnedSlideId(settings.value.pinned_slide),
      eventDays: toEventDays(meta.value.event_days),
      slides: slides.value.docs
        .filter((d) => !quakeSlideIds.has(d.id))
        .filter(isShown)
        .map(toSlide),
      quakeSlides: toQuakeSlides(quake),
      telops: telops.value.docs.map(toTelop),
      timetable: toTimetable({
        eventDays: meta.value.event_days,
        stages: stages.value.docs,
        performanceSlots: slots.value.docs,
      }),
      sponsors: sponsorItems,
      lostItems: [...lostItems.value.docs]
        .sort((a, b) => Date.parse(b.found_at) - Date.parse(a.found_at))
        .map(toLostItem),
      campusMap:
        campusAreas.kind === 'loaded'
          ? { areas: campusAreas.value, points: campusPoints }
          : null,
    },
  };
}

/** 固定状態と表示対象のスライドIDだけをキャッシュなしで返す。固定は有効かつ表示対象のときだけ slide に入る */
export async function getPinState(): Promise<CmsResult<SignagePinState>> {
  const [settings, visible] = await Promise.all([
    cms.findGlobal('signage_settings', { depth: 2 }, { ttlSeconds: 0 }),
    // 未認証の読み取りは公開判定で表示対象のスライドだけに絞られる
    cms.findMany(
      'signage_slides',
      {
        ...ORDERED,
        depth: 0,
        select: { id: true, kind: true },
        joins: { groups: false },
      },
      { ttlSeconds: 0 },
    ),
  ]);
  if (!settings.ok) return settings;
  if (!visible.ok) return visible;
  const visibleSlideIds = visible.value.docs.filter(isShown).map((d) => d.id);
  const ref = settings.value.pinned_slide;
  const slide =
    typeof ref === 'object' &&
    ref !== null &&
    ref.enabled &&
    isShown(ref) &&
    visibleSlideIds.includes(ref.id)
      ? toSlide(ref)
      : null;
  return {
    ok: true,
    value: { serverNow: new Date().toISOString(), slide, visibleSlideIds },
  };
}
