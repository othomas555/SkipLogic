import { subscriptionAllowsOperations } from "../../../lib/subscriptionEntitlement.mjs";
// pages/api/public/quote.js

import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";
import { earliestDelivery, ukHolidays, londonNow, isDeliveryDay } from "../../../lib/publicBookingCalendar";
import { getSkipPricesForPostcodeAdmin } from "../../../lib/getSkipPricesForPostcode";

function asSlug(value) {
  return String(value || "").trim().toLowerCase();
}

function asText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function clampMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const safeBody = req.body && typeof req.body === "object" ? req.body : {};

    const slug = asSlug(safeBody.slug);
    const postcode = asText(safeBody.postcode);
    const placementType = asText(safeBody.placement_type) || "private";
    const permitSettingId = asText(safeBody.permit_setting_id);
    const selectedSkipTypeId = asText(safeBody.skip_type_id);

    if (!slug) {
      return res.status(400).json({ ok: false, error: "Missing slug" });
    }

    if (!postcode) {
      return res.status(400).json({ ok: false, error: "Missing postcode" });
    }

    const supabase = getSupabaseAdmin();

    const { data: subscriber, error: subErr } = await supabase
      .from("subscribers")
      .select(`
        id,
        subscription_status, trial_ends_at, grace_ends_at, locked_at,
        company_name,
        public_booking_enabled,
        public_booking_slug,
        public_booking_title,
        public_booking_notice_days,
        public_booking_notice_working_days,
        public_booking_allow_saturday,
        public_booking_allow_sunday,
        public_booking_max_days_ahead,
        public_booking_cutoff_time,
        public_booking_use_permit_lead_times,
        public_booking_holiday_region,
        public_booking_block_bank_holidays
      `)
      .ilike("public_booking_slug", slug)
      .maybeSingle();

    if (subErr) {
      return res.status(500).json({
        ok: false,
        error: subErr.message || "Failed to load subscriber",
      });
    }

    if (!subscriber || !subscriber.public_booking_enabled || !subscriptionAllowsOperations(subscriber)) {
      return res.status(404).json({
        ok: false,
        error: "Booking page not found",
      });
    }

    const subscriberId = subscriber.id;

    let skipOptions = [];
    try {
      skipOptions = await getSkipPricesForPostcodeAdmin(subscriberId, postcode);
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err?.message || "Failed to look up skip prices for postcode",
      });
    }

    if (!skipOptions.length) {
      return res.status(200).json({
        ok: true,
        subscriber: {
          id: subscriber.id,
          slug: subscriber.public_booking_slug,
          title: subscriber.public_booking_title || subscriber.company_name || "Book a skip",
        },
        postcode,
        serviceable: false,
        message: "We don't serve this postcode or no prices are set.",
        skip_options: [],
        permit: null,
        pricing: null,
        availability: null,
      });
    }

    let permit = null;
    if (placementType === "permit" && permitSettingId) {
      const { data: permitRow, error: permitErr } = await supabase
        .from("permit_settings")
        .select("id, name, price_no_vat, delay_business_days, validity_days, is_active")
        .eq("subscriber_id", subscriberId)
        .eq("id", permitSettingId)
        .eq("is_active", true)
        .maybeSingle();

      if (permitErr) {
        return res.status(500).json({
          ok: false,
          error: permitErr.message || "Failed to load permit setting",
        });
      }

      if (!permitRow) {
        return res.status(400).json({
          ok: false,
          error: "Selected permit setting was not found",
        });
      }

      permit = permitRow;
    }

    const selectedSkip = selectedSkipTypeId
      ? skipOptions.find((s) => String(s.skip_type_id) === selectedSkipTypeId) || null
      : null;

    const skipPriceIncVat = clampMoney(selectedSkip?.price_inc_vat || 0);
    const permitPriceNoVat = clampMoney(permit?.price_no_vat || 0);

    const usePermitLeadTimes = !!subscriber.public_booking_use_permit_lead_times;
    const permitRequired = placementType === "permit" && !!permit && usePermitLeadTimes;

    const { data: blackoutRows, error: blackoutError } = await supabase
      .from("booking_blackouts")
      .select("name, start_date, end_date")
      .eq("subscriber_id", subscriberId);
    if (blackoutError) throw blackoutError;
    const periods = blackoutRows || [];
    const holidays = await ukHolidays(subscriber.public_booking_holiday_region || "england-and-wales");
    const clock = londonNow();
    const cutoff = String(subscriber.public_booking_cutoff_time || "");
    const cutoffMinutes = /^\d{2}:\d{2}$/.test(cutoff)
      ? Number(cutoff.slice(0,2))*60 + Number(cutoff.slice(3,5)) : null;
    const rules = {
      allowSaturday: !!subscriber.public_booking_allow_saturday,
      allowSunday: !!subscriber.public_booking_allow_sunday,
      blockBankHolidays: subscriber.public_booking_block_bank_holidays !== false,
    };
    const earliestDate = earliestDelivery({
      today: clock.today,
      afterCutoff: cutoffMinutes !== null && clock.minutes >= cutoffMinutes,
      noticeDays: Number(subscriber.public_booking_notice_days || 0),
      workingDays: !!subscriber.public_booking_notice_working_days,
      permitDays: permitRequired ? Number(permit?.delay_business_days || 0) : 0,
      holidays, periods, rules,
    });
    const availableDates = [];
    for (let i=0; i<370; i++) {
      const d = new Date(earliestDate+"T12:00:00Z");
      d.setUTCDate(d.getUTCDate()+i);
      const candidate = d.toISOString().slice(0,10);
      if (subscriber.public_booking_max_days_ahead != null) {
        const max = new Date(clock.today+"T12:00:00Z");
        max.setUTCDate(max.getUTCDate()+Number(subscriber.public_booking_max_days_ahead));
        if (candidate > max.toISOString().slice(0,10)) break;
      }
      if (isDeliveryDay(candidate,holidays,periods,rules)) availableDates.push(candidate);
    }
    const availability = { earliestDate, availableDates, periods };

    const total = clampMoney(skipPriceIncVat + permitPriceNoVat);

    return res.status(200).json({
      ok: true,
      subscriber: {
        id: subscriber.id,
        slug: subscriber.public_booking_slug,
        title: subscriber.public_booking_title || subscriber.company_name || "Book a skip",
      },
      postcode,
      serviceable: true,
      message: `Found ${skipOptions.length} skip type(s) for this postcode.`,
      skip_options: skipOptions.map((s) => ({
        skip_type_id: s.skip_type_id,
        skip_type_name: s.skip_type_name,
        price_inc_vat: clampMoney(s.price_inc_vat),
      })),
      selected_skip: selectedSkip
        ? {
            skip_type_id: selectedSkip.skip_type_id,
            skip_type_name: selectedSkip.skip_type_name,
            price_inc_vat: skipPriceIncVat,
          }
        : null,
      permit: permit
        ? {
            id: permit.id,
            name: permit.name,
            price_no_vat: permitPriceNoVat,
            delay_business_days: Number(permit.delay_business_days || 0),
            validity_days: Number(permit.validity_days || 0),
          }
        : null,
      pricing: selectedSkip
        ? {
            skip_price_inc_vat: skipPriceIncVat,
            permit_price_no_vat: permitPriceNoVat,
            total_to_charge: total,
          }
        : null,
      availability: {
        earliest_date: availability.earliestDate,
        available_dates: availability.availableDates,
        shutdowns: availability.periods,
        max_days_ahead:
          subscriber.public_booking_max_days_ahead == null
            ? null
            : Number(subscriber.public_booking_max_days_ahead),
        
      },
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Unexpected error",
    });
  }
}
