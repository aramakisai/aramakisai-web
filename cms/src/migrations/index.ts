import * as migration_20260827_082729_initial from './20260827_082729_initial';
import * as migration_20260827_084210_owner_unique from './20260827_084210_owner_unique';
import * as migration_20260827_084500_schema_constraints from './20260827_084500_schema_constraints';
import * as migration_20260828_134029_authentik_sub from './20260828_134029_authentik_sub';
import * as migration_20260830_073945_add_media_prefix from './20260830_073945_add_media_prefix';
import * as migration_20260917_190645_student_exhibitions_links_stage_name from './20260917_190645_student_exhibitions_links_stage_name';
import * as migration_20260918_015706_student_exhibitions_multi_category_content from './20260918_015706_student_exhibitions_multi_category_content';
import * as migration_20260918_095545_sponsors_tier_plans from './20260918_095545_sponsors_tier_plans';
import * as migration_20260919_080856_map_areas_color_geometry_validation from './20260919_080856_map_areas_color_geometry_validation';
import * as migration_20260922_132853_sponsors_type_drop from './20260922_132853_sponsors_type_drop';
import * as migration_20260922_132916_sponsors_type_add from './20260922_132916_sponsors_type_add';
import * as migration_20260922_134900_event_days_structured from './20260922_134900_event_days_structured';
import * as migration_20260922_155727_festival_meta_access_summary from './20260922_155727_festival_meta_access_summary';
import * as migration_20260923_164954_seo_fields from './20260923_164954_seo_fields';
import * as migration_20260924_130150_exhibitor_admin_ui from './20260924_130150_exhibitor_admin_ui';
import * as migration_20260924_142843_exhibitor_contact_url from './20260924_142843_exhibitor_contact_url';
import * as migration_20260927_074248_student_exhibitions_organization_name_optional from './20260927_074248_student_exhibitions_organization_name_optional';
import * as migration_20260929_054933_map_areas_multi_polygon_hex from './20260929_054933_map_areas_multi_polygon_hex';
import * as migration_20260929_093220_performance_slots_inline_time from './20260929_093220_performance_slots_inline_time';
import * as migration_20260929_111510_map_facilities from './20260929_111510_map_facilities';
import * as migration_20260929_161314_student_exhibitions_menu_open_days from './20260929_161314_student_exhibitions_menu_open_days';
import * as migration_20260930_145729_users_activated_at from './20260930_145729_users_activated_at';
import * as migration_20260930_185535_student_exhibitions_category_placement from './20260930_185535_student_exhibitions_category_placement';
import * as migration_20261003_155255_parking_lots from './20261003_155255_parking_lots';
import * as migration_20261009_100051_media_public_null from './20261009_100051_media_public_null';
import * as migration_20261009_110654_purge_media_edge_cache from './20261009_110654_purge_media_edge_cache';
import * as migration_20261010_004355_signage from './20261010_004355_signage';
import * as migration_20261010_150844_telop_label_free_text from './20261010_150844_telop_label_free_text';
import * as migration_20261013_150312_signage_quake from './20261013_150312_signage_quake';
import * as migration_20261013_172130_site_settings_and_cleanup_a from './20261013_172130_site_settings_and_cleanup_a';
import * as migration_20261014_072436_invite_claimed_job from './20261014_072436_invite_claimed_job';
import * as migration_20261014_073409_drop_legacy_globals_and_sort from './20261014_073409_drop_legacy_globals_and_sort';
import * as migration_20261025_082958_add_student_exhibitions_versions from './20261025_082958_add_student_exhibitions_versions';
import * as migration_20261026_152813_navigation from './20261026_152813_navigation';
import * as migration_20261027_074658_parking_camera_endpoint from './20261027_074658_parking_camera_endpoint';
import * as migration_20261028_040027_regional_sponsor_map_schema from './20261028_040027_regional_sponsor_map_schema';
import * as migration_20261029_133248_sponsors_vendor_group from './20261029_133248_sponsors_vendor_group';
import * as migration_20261030_103246_add_media_small_size from './20261030_103246_add_media_small_size';
import * as migration_20261031_055622_site_settings_access from './20261031_055622_site_settings_access';
import * as migration_20261031_104936_sponsors_type_personal from './20261031_104936_sponsors_type_personal';
import * as migration_20261031_134723_remove_access_page from './20261031_134723_remove_access_page';
import * as migration_20261102_043230_parking_device_log from './20261102_043230_parking_device_log';
import * as migration_20261102_072553_signage_trial_run from './20261102_072553_signage_trial_run';
import * as migration_20261105_162724_ingest_parking_snapshot_job from './20261105_162724_ingest_parking_snapshot_job';
import * as migration_20261106_111953_parking_camera_judge_health from './20261106_111953_parking_camera_judge_health';
import * as migration_20261111_134530_signage_slide_animated_logo from './20261111_134530_signage_slide_animated_logo';
import * as migration_20261111_141522_topics_embed from './20261111_141522_topics_embed';
import * as migration_20261228_044800_parking_jobs_removal from './20261228_044800_parking_jobs_removal';
import * as migration_20261230_144749_google_login from './20261230_144749_google_login';
import * as migration_20261231_000000_drop_authentik_sub from './20261231_000000_drop_authentik_sub';

export const migrations = [
  {
    up: migration_20260827_082729_initial.up,
    down: migration_20260827_082729_initial.down,
    name: '20260827_082729_initial',
  },
  {
    up: migration_20260827_084210_owner_unique.up,
    down: migration_20260827_084210_owner_unique.down,
    name: '20260827_084210_owner_unique',
  },
  {
    up: migration_20260827_084500_schema_constraints.up,
    down: migration_20260827_084500_schema_constraints.down,
    name: '20260827_084500_schema_constraints',
  },
  {
    up: migration_20260828_134029_authentik_sub.up,
    down: migration_20260828_134029_authentik_sub.down,
    name: '20260828_134029_authentik_sub',
  },
  {
    up: migration_20260830_073945_add_media_prefix.up,
    down: migration_20260830_073945_add_media_prefix.down,
    name: '20260830_073945_add_media_prefix',
  },
  {
    up: migration_20260917_190645_student_exhibitions_links_stage_name.up,
    down: migration_20260917_190645_student_exhibitions_links_stage_name.down,
    name: '20260917_190645_student_exhibitions_links_stage_name',
  },
  {
    up: migration_20260918_015706_student_exhibitions_multi_category_content.up,
    down: migration_20260918_015706_student_exhibitions_multi_category_content.down,
    name: '20260918_015706_student_exhibitions_multi_category_content',
  },
  {
    up: migration_20260918_095545_sponsors_tier_plans.up,
    down: migration_20260918_095545_sponsors_tier_plans.down,
    name: '20260918_095545_sponsors_tier_plans',
  },
  {
    up: migration_20260919_080856_map_areas_color_geometry_validation.up,
    down: migration_20260919_080856_map_areas_color_geometry_validation.down,
    name: '20260919_080856_map_areas_color_geometry_validation',
  },
  {
    up: migration_20260922_132853_sponsors_type_drop.up,
    down: migration_20260922_132853_sponsors_type_drop.down,
    name: '20260922_132853_sponsors_type_drop',
  },
  {
    up: migration_20260922_132916_sponsors_type_add.up,
    down: migration_20260922_132916_sponsors_type_add.down,
    name: '20260922_132916_sponsors_type_add',
  },
  {
    up: migration_20260922_134900_event_days_structured.up,
    down: migration_20260922_134900_event_days_structured.down,
    name: '20260922_134900_event_days_structured',
  },
  {
    up: migration_20260922_155727_festival_meta_access_summary.up,
    down: migration_20260922_155727_festival_meta_access_summary.down,
    name: '20260922_155727_festival_meta_access_summary',
  },
  {
    up: migration_20260923_164954_seo_fields.up,
    down: migration_20260923_164954_seo_fields.down,
    name: '20260923_164954_seo_fields',
  },
  {
    up: migration_20260924_130150_exhibitor_admin_ui.up,
    down: migration_20260924_130150_exhibitor_admin_ui.down,
    name: '20260924_130150_exhibitor_admin_ui',
  },
  {
    up: migration_20260924_142843_exhibitor_contact_url.up,
    down: migration_20260924_142843_exhibitor_contact_url.down,
    name: '20260924_142843_exhibitor_contact_url',
  },
  {
    up: migration_20260927_074248_student_exhibitions_organization_name_optional.up,
    down: migration_20260927_074248_student_exhibitions_organization_name_optional.down,
    name: '20260927_074248_student_exhibitions_organization_name_optional',
  },
  {
    up: migration_20260929_054933_map_areas_multi_polygon_hex.up,
    down: migration_20260929_054933_map_areas_multi_polygon_hex.down,
    name: '20260929_054933_map_areas_multi_polygon_hex',
  },
  {
    up: migration_20260929_093220_performance_slots_inline_time.up,
    down: migration_20260929_093220_performance_slots_inline_time.down,
    name: '20260929_093220_performance_slots_inline_time',
  },
  {
    up: migration_20260929_111510_map_facilities.up,
    down: migration_20260929_111510_map_facilities.down,
    name: '20260929_111510_map_facilities',
  },
  {
    up: migration_20260929_161314_student_exhibitions_menu_open_days.up,
    down: migration_20260929_161314_student_exhibitions_menu_open_days.down,
    name: '20260929_161314_student_exhibitions_menu_open_days',
  },
  {
    up: migration_20260930_145729_users_activated_at.up,
    down: migration_20260930_145729_users_activated_at.down,
    name: '20260930_145729_users_activated_at',
  },
  {
    up: migration_20260930_185535_student_exhibitions_category_placement.up,
    down: migration_20260930_185535_student_exhibitions_category_placement.down,
    name: '20260930_185535_student_exhibitions_category_placement',
  },
  {
    up: migration_20261003_155255_parking_lots.up,
    down: migration_20261003_155255_parking_lots.down,
    name: '20261003_155255_parking_lots',
  },
  {
    up: migration_20261009_100051_media_public_null.up,
    down: migration_20261009_100051_media_public_null.down,
    name: '20261009_100051_media_public_null',
  },
  {
    up: migration_20261009_110654_purge_media_edge_cache.up,
    down: migration_20261009_110654_purge_media_edge_cache.down,
    name: '20261009_110654_purge_media_edge_cache',
  },
  {
    up: migration_20261010_004355_signage.up,
    down: migration_20261010_004355_signage.down,
    name: '20261010_004355_signage',
  },
  {
    up: migration_20261010_150844_telop_label_free_text.up,
    down: migration_20261010_150844_telop_label_free_text.down,
    name: '20261010_150844_telop_label_free_text',
  },
  {
    up: migration_20261013_150312_signage_quake.up,
    down: migration_20261013_150312_signage_quake.down,
    name: '20261013_150312_signage_quake',
  },
  {
    up: migration_20261013_172130_site_settings_and_cleanup_a.up,
    down: migration_20261013_172130_site_settings_and_cleanup_a.down,
    name: '20261013_172130_site_settings_and_cleanup_a',
  },
  {
    up: migration_20261014_072436_invite_claimed_job.up,
    down: migration_20261014_072436_invite_claimed_job.down,
    name: '20261014_072436_invite_claimed_job',
  },
  {
    up: migration_20261014_073409_drop_legacy_globals_and_sort.up,
    down: migration_20261014_073409_drop_legacy_globals_and_sort.down,
    name: '20261014_073409_drop_legacy_globals_and_sort',
  },
  {
    up: migration_20261025_082958_add_student_exhibitions_versions.up,
    down: migration_20261025_082958_add_student_exhibitions_versions.down,
    name: '20261025_082958_add_student_exhibitions_versions',
  },
  {
    up: migration_20261026_152813_navigation.up,
    down: migration_20261026_152813_navigation.down,
    name: '20261026_152813_navigation',
  },
  {
    up: migration_20261027_074658_parking_camera_endpoint.up,
    down: migration_20261027_074658_parking_camera_endpoint.down,
    name: '20261027_074658_parking_camera_endpoint',
  },
  {
    up: migration_20261028_040027_regional_sponsor_map_schema.up,
    down: migration_20261028_040027_regional_sponsor_map_schema.down,
    name: '20261028_040027_regional_sponsor_map_schema',
  },
  {
    up: migration_20261029_133248_sponsors_vendor_group.up,
    down: migration_20261029_133248_sponsors_vendor_group.down,
    name: '20261029_133248_sponsors_vendor_group',
  },
  {
    up: migration_20261030_103246_add_media_small_size.up,
    down: migration_20261030_103246_add_media_small_size.down,
    name: '20261030_103246_add_media_small_size',
  },
  {
    up: migration_20261031_055622_site_settings_access.up,
    down: migration_20261031_055622_site_settings_access.down,
    name: '20261031_055622_site_settings_access',
  },
  {
    up: migration_20261031_104936_sponsors_type_personal.up,
    down: migration_20261031_104936_sponsors_type_personal.down,
    name: '20261031_104936_sponsors_type_personal',
  },
  {
    up: migration_20261031_134723_remove_access_page.up,
    down: migration_20261031_134723_remove_access_page.down,
    name: '20261031_134723_remove_access_page',
  },
  {
    up: migration_20261102_043230_parking_device_log.up,
    down: migration_20261102_043230_parking_device_log.down,
    name: '20261102_043230_parking_device_log',
  },
  {
    up: migration_20261102_072553_signage_trial_run.up,
    down: migration_20261102_072553_signage_trial_run.down,
    name: '20261102_072553_signage_trial_run',
  },
  {
    up: migration_20261105_162724_ingest_parking_snapshot_job.up,
    down: migration_20261105_162724_ingest_parking_snapshot_job.down,
    name: '20261105_162724_ingest_parking_snapshot_job',
  },
  {
    up: migration_20261106_111953_parking_camera_judge_health.up,
    down: migration_20261106_111953_parking_camera_judge_health.down,
    name: '20261106_111953_parking_camera_judge_health',
  },
  {
    up: migration_20261111_134530_signage_slide_animated_logo.up,
    down: migration_20261111_134530_signage_slide_animated_logo.down,
    name: '20261111_134530_signage_slide_animated_logo',
  },
  {
    up: migration_20261111_141522_topics_embed.up,
    down: migration_20261111_141522_topics_embed.down,
    name: '20261111_141522_topics_embed',
  },
  {
    up: migration_20261228_044800_parking_jobs_removal.up,
    down: migration_20261228_044800_parking_jobs_removal.down,
    name: '20261228_044800_parking_jobs_removal',
  },
  {
    up: migration_20261230_144749_google_login.up,
    down: migration_20261230_144749_google_login.down,
    name: '20261230_144749_google_login',
  },
  {
    up: migration_20261231_000000_drop_authentik_sub.up,
    down: migration_20261231_000000_drop_authentik_sub.down,
    name: '20261231_000000_drop_authentik_sub',
  },
];
