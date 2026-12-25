-- Phase 1G: a card's start can have a time of day, like its end (ADR-0028).
--
-- `start_at` has always been an exact moment (timestamptz), but the app only
-- let people choose a day and stored that day's midnight in their own time
-- zone. Which zone that was is not recorded, so a time must not be invented for
-- those cards: this flag starts as false for every existing card, their stored
-- moments are not touched, and they keep being shown as a day without a time
-- until someone chooses one. Forward-only; no stored date changes.

alter table cards
    add column start_has_time boolean not null default false;

comment on column cards.start_has_time is
    'true: start_at is a chosen moment. false: start_at stands for a whole day (midnight in the zone of whoever set it).';
