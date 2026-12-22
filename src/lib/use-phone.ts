/**
 * טלפון או לא (רוחב המסך), ו"להציג בכל זאת" — בחירה שנשמרת עד שסוגרים את הדפדפן (sessionStorage).
 */
import { useEffect, useState } from "react";
import { PHONE_MAX_WIDTH } from "@/lib/mes/rules/phone";
import { safeSession } from "@/lib/safe-storage";

const QUERY = `(max-width: ${PHONE_MAX_WIDTH}px)`;
const FULL_KEY = "gf-phone-full";

export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && window.matchMedia(QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(QUERY);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return phone;
}

export function phoneFullView(): boolean {
  try {
    return safeSession.getItem(FULL_KEY) === "1";
  } catch {
    return false;
  }
}

export function setPhoneFullView(on: boolean) {
  try {
    if (on) safeSession.setItem(FULL_KEY, "1");
    else safeSession.removeItem(FULL_KEY);
  } catch {
    // בלי שמירה: הבחירה נשארת רק במסך הזה
  }
}

/** האם התנאי (media query) מתקיים עכשיו — מתעדכן כשהחלון משנה רוחב. להחלטות על נתונים בלבד; המראה — ב־CSS */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setOn(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [query]);
  return on;
}
