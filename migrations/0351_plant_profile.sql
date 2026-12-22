-- The plant's identity on its documents (self-setup SaaS gap review, CTO 9.12.2026): name, tax id, address, phone, email, website, logo,
-- footer and terms, and who gets which mail. Until now the code printed the reference plant's (אות הזהב) details on every plant's delivery
-- note, Packing List, quote, C.O.C, pallet sign and tech sheet, and sent material requests and the monthly meals report to its people.
-- Now every document reads its plant's row (src/lib/mes/plant-profile.server.ts, rules/plant-profile.ts). A plant with no row prints those
-- places blank, never another plant's details.
--
-- `lines` holds the exact text of a document line where the reference plant's documents always used a wording of their own (the quote's
-- address line, the pallet sign's address, the English phone numbers...), so its documents stay byte for byte as they were. A new plant has
-- none: its lines are composed from the fields. `recipients` = purpose → list of addresses ("materials", "meals_month").
--
-- Additive only: one new table, and one DATA row for the reference plant with exactly the constants the code had on 9.12.2026.
-- Down (manual): drop table plant_profile;
set local lock_timeout = '5s';

create table if not exists plant_profile (
  plant_id text primary key references plants(id) on delete cascade,
  name_he text not null default '',
  name_en text not null default '',
  -- the short name in running text ("בשם אות הזהב", "Packing List … from Gold Letter")
  short_he text not null default '',
  short_en text not null default '',
  tax_id text not null default '',
  address_he text not null default '',
  address_en text not null default '',
  phone text not null default '',
  fax text not null default '',
  email text not null default '',
  website text not null default '',
  -- images: a path under /public, or a private Blob ref "blob:plants/<plant>/profile/…" (files/blob.server.ts)
  logo_url text not null default '',
  mark_url text not null default '',
  banner_url text not null default '',
  signature_url text not null default '',
  signature_en_url text not null default '',
  footer_he text not null default '',
  footer_en text not null default '',
  terms_he text not null default '',
  terms_en text not null default '',
  lines jsonb not null default '{}'::jsonb,
  recipients jsonb not null default '{}'::jsonb,
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

-- REFERENCE PLANT DATA (plant-profile.test.ts runs this block on a test plant and renders every document against main's golden files)
do $$
declare
  v_known constant text := '00000000-0000-4000-8000-000000000001';
  v_plant text;
  v_name text;
  v_has text;
begin
  -- the home plant, as homePlantId() in api/core.ts: the first regular (not trial) plant of the install
  select p.id, p.name into v_plant, v_name from plants p
  where not exists (select 1 from trial_plants t where t.plant_id = p.id)
  order by p.created_at, p.id limit 1;
  if v_plant is null then
    raise notice '0351: no plant in this database; nothing to fill';
    return;
  end if;
  if exists (select 1 from plants where id = v_known) and v_plant <> v_known then
    raise exception '0351: the home plant is % but the reference plant % exists too; refusing to guess', v_plant, v_known;
  end if;
  if v_plant <> v_known and coalesce(v_name, '') not like '%אות הזהב%' then
    raise notice '0351: the home plant here (%) is not the reference plant; nothing to fill', v_name;
    return;
  end if;
  if exists (select 1 from trial_plants where plant_id = v_plant) then
    raise exception '0351: % is a trial plant', v_plant;
  end if;
  select name_he into v_has from plant_profile where plant_id = v_plant;
  if v_has is not null and v_has <> 'אות הזהב תעשיית אריזות ודפוס בע״מ' then
    raise exception '0351: plant % already has its own profile (%); not overwriting', v_plant, v_has;
  end if;

  insert into plant_profile (
    plant_id, name_he, name_en, short_he, short_en, tax_id, address_he, address_en, phone, fax, email, website,
    logo_url, mark_url, banner_url, signature_url, signature_en_url, footer_he, footer_en, lines, recipients, updated_by
  ) values (
    v_plant,
    'אות הזהב תעשיית אריזות ודפוס בע״מ',
    'Gold Letter Packaging Ind Ltd',
    'אות הזהב',
    'Gold Letter',
    '51-900003-8',
    'רח׳ דגניה 20, אזור התעשייה הצפוני, נתניה 4237661 · ת.ד. 13166',
    'Deganya St., Ind. Zone, P.o.b 13166, Netanya 4237661 Israel',
    '09-5550010',
    '09-5550011',
    'user18@example.com',
    'www.plant.example',
    '/brand/goldletter-logo.png',
    '/brand/letter-mark.jpg',
    '/brand/letter-banner.jpg',
    '/brand/signature.png',
    '/brand/signature-en.png',
    'מסמך ממוחשב · הופק ע״י GOLD FLOW · Gold Letter Packaging Solutions',
    'Computerized document · Issued by GOLD FLOW · Gold Letter Packaging Solutions',
    jsonb_build_object(
      'delivery.name', 'אות הזהב תעשיות אריזות ודפוס בע״מ',
      'mark.alt', 'GoldLetter',
      'packing.contact', 'E-mail: user18@example.com  *  http://www.plant.example  *  Tel: +972-9-5550010  *  Fax: +972-9-5550011',
      'sign.address_he', 'רח׳ דגניה 20, אזור התעשייה הצפוני נתניה · ת.ד. 13166 · מיקוד 42378',
      'sign.address_en', '20 Degania St., North Industrial Zone, Netanya · P.O.B. 13166 · Zip 42378 · Israel',
      'sign.contact_en', 'Tel +972-9-5550010 · Fax +972-9-5550011 · user18@example.com · www.plant.example',
      'quote.address', 'רח׳ דגניה 20 אזה״ת הצפוני נתניה 42378, ת.ד. 13166, טל. 09-5550010 ; פקס: 09-5550011',
      'quote.web', 'www.gold-letter.com',
      'order.address_en', 'Deganya St., Ind. Zone, P.O.B 13166, Netanya 4237661 Israel · +972-9-5550010'
    ),
    jsonb_build_object(
      'materials', jsonb_build_array('user18@example.com', 'user3@example.com'),
      'meals_month', jsonb_build_array('user25@example.com', 'user18@example.com', 'user26@example.com', 'user3@example.com')
    ),
    'migration 0351'
  )
  on conflict (plant_id) do nothing;
  if not exists (select 1 from plant_profile where plant_id = v_plant and tax_id = '51-900003-8') then
    raise exception '0351: the reference plant row was not written';
  end if;
end $$;
-- END REFERENCE PLANT DATA
