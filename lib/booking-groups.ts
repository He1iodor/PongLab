type BookingGroupConfig = {
  url: string;
  key: string;
};

type BookingGroupLookup = {
  booking_request_key?: unknown;
  user_id?: unknown;
};

export type BookingGroupMember = {
  id: string;
  booking_request_key: string | null;
  user_id: string;
  table_id: string;
  start_at: string;
  end_at: string;
  status: string;
  payment_status: string;
};

function apiHeaders(key: string) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
}

function quotedPostgrestValue(value: string) {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
}

async function getRows<T>(url: URL, key: string): Promise<T[]> {
  const response = await fetch(url, {
    headers: apiHeaders(key),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error("Could not load the booking group.");
  }

  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) {
    throw new Error("Invalid booking group response.");
  }

  return rows as T[];
}

/**
 * Returns the active group size, capped at nine, or 1 for an ungrouped or
 * missing booking. Inactive historical extension rows do not block operations
 * on the remaining active booking group; nine also identifies invalid groups
 * above the supported eight-hour limit.
 */
export async function getBookingGroupSize(
  config: BookingGroupConfig,
  bookingId: string,
  userId?: string,
): Promise<number> {
  const supabaseUrl = config.url?.replace(/\/+$/, "");
  if (!supabaseUrl || !config.key) {
    throw new Error("Supabase configuration is unavailable.");
  }

  const bookingUrl = new URL(`${supabaseUrl}/rest/v1/bookings`);
  bookingUrl.searchParams.set("select", "booking_request_key,user_id");
  bookingUrl.searchParams.set("id", `eq.${bookingId}`);
  if (userId) bookingUrl.searchParams.set("user_id", `eq.${userId}`);
  bookingUrl.searchParams.set("limit", "1");

  const bookings = await getRows<BookingGroupLookup>(bookingUrl, config.key);
  const booking = bookings[0];
  const requestKey = booking?.booking_request_key;
  if (typeof requestKey !== "string" || requestKey.trim().length === 0) {
    return 1;
  }

  const groupUrl = new URL(`${supabaseUrl}/rest/v1/bookings`);
  groupUrl.searchParams.set("select", "id");
  groupUrl.searchParams.set(
    "booking_request_key",
    `eq.${quotedPostgrestValue(requestKey)}`,
  );
  const groupUserId = userId ?? booking.user_id;
  if (typeof groupUserId === "string") {
    groupUrl.searchParams.set("user_id", `eq.${groupUserId}`);
  }
  groupUrl.searchParams.set("status", "in.(pending_payment,confirmed)");
  groupUrl.searchParams.set("limit", "9");

  const members = await getRows<{ id: string }>(groupUrl, config.key);
  return Math.max(1, members.length);
}

/** Load the active booking rows in one group, ordered from the first hour onward. */
export async function getBookingGroupMembers(
  config: BookingGroupConfig,
  bookingId: string,
  userId?: string,
): Promise<BookingGroupMember[]> {
  const supabaseUrl = config.url?.replace(/\/+$/, "");
  if (!supabaseUrl || !config.key) {
    throw new Error("Supabase configuration is unavailable.");
  }

  const bookingUrl = new URL(`${supabaseUrl}/rest/v1/bookings`);
  bookingUrl.searchParams.set(
    "select",
    "id,booking_request_key,user_id,table_id,start_at,end_at,status,payment_status",
  );
  bookingUrl.searchParams.set("id", `eq.${bookingId}`);
  if (userId) bookingUrl.searchParams.set("user_id", `eq.${userId}`);
  bookingUrl.searchParams.set("limit", "1");

  const sourceRows = await getRows<BookingGroupMember>(bookingUrl, config.key);
  const source = sourceRows[0];
  if (!source) return [];

  const requestKey = source.booking_request_key;
  if (typeof requestKey !== "string" || requestKey.trim().length === 0) {
    return [source];
  }

  const groupUrl = new URL(`${supabaseUrl}/rest/v1/bookings`);
  groupUrl.searchParams.set(
    "select",
    "id,booking_request_key,user_id,table_id,start_at,end_at,status,payment_status",
  );
  groupUrl.searchParams.set(
    "booking_request_key",
    `eq.${quotedPostgrestValue(requestKey)}`,
  );
  groupUrl.searchParams.set("user_id", `eq.${userId ?? source.user_id}`);
  groupUrl.searchParams.set("status", "in.(pending_payment,confirmed)");
  groupUrl.searchParams.set("order", "start_at.asc,id.asc");
  groupUrl.searchParams.set("limit", "9");

  return getRows<BookingGroupMember>(groupUrl, config.key);
}
