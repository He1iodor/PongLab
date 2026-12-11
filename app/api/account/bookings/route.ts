
import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type BookingRow = {
  id: string;
  table_id: string;
  start_at: string;
  end_at: string;
  status: string;
  payment_status: string;
  funding_method: "cash" | "pass" | null;
  price_rub: number;
  payment_init_started_at: string | null;
  payment_id: string | null;
  payment_group_id: string | null;
  booking_request_key: string | null;
  hold_expires_at: string | null;
  created_at: string;
  updated_at: string;
};

type TableRow = { id: string; name: string; studio_id: string };
type StudioRow = {
  id: string;
  name: string;
  address: string | null;
  timezone: string | null;
};
type DeviceRow = {
  id: string;
  studio_id: string;
  door_state: "open" | "closed" | "unknown";
  last_seen_at: string | null;
};
type FailureRow = {
  payment_group_id: string;
  failure_reason: string | null;
};

type BookingOperationRow = {
  id: string;
  booking_id: string;
  status: string;
  operation_type: string;
  source_payment_group_id: string | null;
  adjustment_payment_group_id: string | null;
  price_difference_rub: number;
  expires_at: string | null;
  completed_at: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
};

type LatePaymentOperationRow = {
  id: string;
  booking_id: string;
  status: string;
  operation_type: string;
  source_payment_group_id: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
};

type PaymentRefundRow = {
  id: string;
  booking_operation_id: string;
  payment_group_id: string;
  status: string;
  amount_rub: number;
  failure_reason: string | null;
  created_at: string;
  succeeded_at: string | null;
};

type PaymentGroupRow = {
  id: string;
  paid_at: string | null;
  status: string;
};

function errorResponse(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

function getConfig() {
  const url = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY;
  return url && key ? { url, key } : null;
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function apiHeaders(key: string) {
  return { apikey: key, Authorization: `Bearer ${key}` };
}

async function getRows<T>(
  url: string,
  key: string,
  table: string,
  query: Record<string, string>,
): Promise<T[]> {
  const target = new URL(`${url}/rest/v1/${table}`);

  for (const [name, value] of Object.entries(query)) {
    target.searchParams.set(name, value);
  }

  const response = await fetch(target, {
    headers: apiHeaders(key),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    console.error(
      `Account bookings query failed (${table}):`,
      response.status,
      await response.text(),
    );
    throw new Error("Не удалось загрузить бронирования.");
  }

  const data: unknown = await response.json();

  if (!Array.isArray(data)) {
    throw new Error("Получен некорректный ответ базы данных.");
  }

  return data as T[];
}

function uniqueIds(values: Array<string | null | undefined>) {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

function quotedPostgrestList(values: string[]) {
  return `in.(${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`).join(",")})`;
}

function isManualResolutionRequired(
  metadata: Record<string, unknown> | null,
) {
  return metadata?.manual_resolution_required === true;
}

function isActiveTransferStatus(status: string) {
  return [
    "requested",
    "offered",
    "awaiting_payment",
    "processing",
  ].includes(status);
}

function isUnresolvedRefundStatus(status: string) {
  return status === "pending" || status === "succeeded";
}

function addThirtyDays(value: string) {
  const timestamp = Date.parse(value);

  if (!Number.isFinite(timestamp)) return null;

  return new Date(timestamp + 30 * 24 * 60 * 60 * 1000).toISOString();
}

export async function GET(request: NextRequest) {
  const sessionToken = request.cookies.get("ponglab_session")?.value;

  if (!sessionToken || !/^[a-f0-9]{64}$/i.test(sessionToken)) {
    return errorResponse(
      "Войдите в личный кабинет, чтобы просмотреть бронирования.",
      401,
    );
  }

  const config = getConfig();

  if (!config) {
    return errorResponse("Сервис временно недоступен.", 503);
  }

  try {
    const sessions = await getRows<{ user_id: string }>(
      config.url,
      config.key,
      "user_sessions",
      {
        select: "user_id",
        token_hash: `eq.${hashToken(sessionToken)}`,
        expires_at: `gt.${new Date().toISOString()}`,
        limit: "1",
      },
    );

    const userId = sessions[0]?.user_id;

    if (!userId) {
      const response = NextResponse.json(
        { error: "Сессия истекла. Войдите в личный кабинет повторно." },
        {
          status: 401,
          headers: { "Cache-Control": "no-store" },
        },
      );

      response.cookies.set("ponglab_session", "", {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: 0,
      });

      return response;
    }

    const rows = await getRows<BookingRow>(
      config.url,
      config.key,
      "bookings",
      {
        select:
          "id,table_id,start_at,end_at,status,payment_status,funding_method,price_rub,payment_init_started_at,payment_id,payment_group_id,booking_request_key,hold_expires_at,created_at,updated_at",
        user_id: `eq.${userId}`,
        booking_operation_id: "is.null",
        order: "start_at.desc",
        limit: "100",
      },
    );

    if (rows.length === 0) {
      return NextResponse.json(
        { bookings: [] },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const bookingIds = uniqueIds(rows.map((booking) => booking.id));
    const bookingRequestKeys = uniqueIds(rows.map((booking) => booking.booking_request_key));
    const bookingGroupRows = bookingRequestKeys.length > 0
      ? await getRows<Pick<BookingRow, "id" | "booking_request_key" | "start_at" | "status">>(
          config.url,
          config.key,
          "bookings",
          {
            select: "id,booking_request_key,start_at,status",
            user_id: `eq.${userId}`,
            booking_request_key: quotedPostgrestList(bookingRequestKeys),
            status: "in.(pending_payment,confirmed)",
            limit: "1000",
          },
        )
      : [];
    const bookingGroupMembersByKey = new Map<
      string,
      Array<Pick<BookingRow, "id" | "booking_request_key" | "start_at" | "status">>
    >();
    for (const booking of bookingGroupRows) {
      if (!booking.booking_request_key) continue;
      const members = bookingGroupMembersByKey.get(booking.booking_request_key) ?? [];
      members.push(booking);
      bookingGroupMembersByKey.set(booking.booking_request_key, members);
    }

    // Transfer history remains separate from late-payment refunds.
    const operations = await getRows<BookingOperationRow>(
      config.url,
      config.key,
      "booking_operations",
      {
        select:
          "id,booking_id,status,operation_type,source_payment_group_id,adjustment_payment_group_id,price_difference_rub,expires_at,completed_at,metadata,created_at,updated_at",
        user_id: `eq.${userId}`,
        booking_id: `in.(${bookingIds.join(",")})`,
        operation_type: "eq.transfer",
        order: "created_at.desc",
        limit: "500",
      },
    );

    const operationIds = uniqueIds(operations.map((operation) => operation.id));

    const refunds = operationIds.length
      ? await getRows<PaymentRefundRow>(
          config.url,
          config.key,
          "payment_refunds",
          {
            select:
              "id,booking_operation_id,payment_group_id,status,amount_rub,failure_reason,created_at,succeeded_at",
            booking_operation_id: `in.(${operationIds.join(",")})`,
            order: "created_at.desc",
            limit: "500",
          },
        )
      : [];

    // Late-payment refund operations are stored separately.
    // One payment group can be linked to several original bookings.
    const latePaymentOperations = await getRows<LatePaymentOperationRow>(
      config.url,
      config.key,
      "booking_operations",
      {
        select:
          "id,booking_id,status,operation_type,source_payment_group_id,metadata,created_at",
        user_id: `eq.${userId}`,
        booking_id: `in.(${bookingIds.join(",")})`,
        operation_type: "eq.late_payment_refund",
        order: "created_at.desc",
        limit: "500",
      },
    );

    const latePaymentOperationIds = uniqueIds(
      latePaymentOperations.map((operation) => operation.id),
    );

    const latePaymentRefunds = latePaymentOperationIds.length
      ? await getRows<PaymentRefundRow>(
          config.url,
          config.key,
          "payment_refunds",
          {
            select:
              "id,booking_operation_id,payment_group_id,status,amount_rub,failure_reason,created_at,succeeded_at",
            booking_operation_id: `in.(${latePaymentOperationIds.join(",")})`,
            order: "created_at.desc",
            limit: "500",
          },
        )
      : [];

    const operationIdsByBooking = new Map<string, BookingOperationRow[]>();

    for (const operation of operations) {
      const list = operationIdsByBooking.get(operation.booking_id) ?? [];
      list.push(operation);
      operationIdsByBooking.set(operation.booking_id, list);
    }

    const refundsByOperation = new Map<string, PaymentRefundRow[]>();

    for (const refund of refunds) {
      const list = refundsByOperation.get(refund.booking_operation_id) ?? [];
      list.push(refund);
      refundsByOperation.set(refund.booking_operation_id, list);
    }

    const latePaymentOperationsByBooking = new Map<
      string,
      LatePaymentOperationRow[]
    >();

    for (const operation of latePaymentOperations) {
      const metadataBookingIdsValue =
        operation.metadata?.late_payment_booking_ids;

      const metadataBookingIds = Array.isArray(metadataBookingIdsValue)
        ? metadataBookingIdsValue.filter(
            (id: unknown): id is string => typeof id === "string",
          )
        : [];

      const linkedBookingIds = uniqueIds([
        operation.booking_id,
        ...metadataBookingIds,
      ]);

      for (const bookingId of linkedBookingIds) {
        const list =
          latePaymentOperationsByBooking.get(bookingId) ?? [];
        list.push(operation);
        latePaymentOperationsByBooking.set(bookingId, list);
      }
    }

    const lateRefundsByOperation = new Map<string, PaymentRefundRow[]>();

    for (const refund of latePaymentRefunds) {
      const list =
        lateRefundsByOperation.get(refund.booking_operation_id) ?? [];
      list.push(refund);
      lateRefundsByOperation.set(refund.booking_operation_id, list);
    }

    // Existing payment-group data is used for the purchase timestamp
    // and the existing transfer deadline calculation.
    const paymentGroupIds = uniqueIds([
      ...rows.map((booking) => booking.payment_group_id),
      ...operations.map((operation) => operation.source_payment_group_id),
      ...operations.map((operation) => operation.adjustment_payment_group_id),
      ...refunds.map((refund) => refund.payment_group_id),
      ...latePaymentOperations.map(
        (operation) => operation.source_payment_group_id,
      ),
    ]);

    const paymentGroups = paymentGroupIds.length
      ? await getRows<PaymentGroupRow>(
          config.url,
          config.key,
          "payment_groups",
          {
            select: "id,paid_at,status",
            id: `in.(${paymentGroupIds.join(",")})`,
            user_id: `eq.${userId}`,
            limit: "500",
          },
        )
      : [];

    const paymentGroupById = new Map(
      paymentGroups.map((group) => [group.id, group]),
    );

    const tableIds = uniqueIds(rows.map((booking) => booking.table_id));

    const tables = await getRows<TableRow>(
      config.url,
      config.key,
      "studio_tables",
      {
        select: "id,name,studio_id",
        id: `in.(${tableIds.join(",")})`,
      },
    );

    const tableById = new Map(tables.map((table) => [table.id, table]));
    const studioIds = uniqueIds(tables.map((table) => table.studio_id));

    const studios = studioIds.length
      ? await getRows<StudioRow>(
          config.url,
          config.key,
          "studios",
          {
            select: "id,name,address,timezone",
            id: `in.(${studioIds.join(",")})`,
          },
        )
      : [];

    const studioById = new Map(studios.map((studio) => [studio.id, studio]));

    // A door controller is valid only when the studio has exactly one
    // active door device. This matches the existing unlock API.
    const devices = studioIds.length
      ? await getRows<DeviceRow>(
          config.url,
          config.key,
          "access_devices",
          {
            select: "id,studio_id,door_state,last_seen_at",
            studio_id: `in.(${studioIds.join(",")})`,
            device_type: "eq.door",
            status: "eq.active",
            limit: "500",
          },
        )
      : [];

    const devicesByStudio = new Map<string, DeviceRow[]>();

    for (const device of devices) {
      const list = devicesByStudio.get(device.studio_id) ?? [];
      list.push(device);
      devicesByStudio.set(device.studio_id, list);
    }

    // Existing owner-scoped RPC for payment failure reasons.
    const bookingPaymentGroupIds = uniqueIds(
      rows.map((booking) => booking.payment_group_id),
    );

    const failureByGroup = new Map<string, string | null>();

    if (bookingPaymentGroupIds.length > 0) {
      try {
        const failureResponse = await fetch(
          `${config.url}/rest/v1/rpc/get_account_payment_failure_reasons`,
          {
            method: "POST",
            headers: {
              ...apiHeaders(config.key),
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              p_user_id: userId,
              p_payment_group_ids: bookingPaymentGroupIds,
            }),
            cache: "no-store",
            signal: AbortSignal.timeout(10000),
          },
        );

        if (failureResponse.ok) {
          const failures = (await failureResponse.json()) as FailureRow[];

          if (Array.isArray(failures)) {
            for (const failure of failures) {
              failureByGroup.set(
                failure.payment_group_id,
                failure.failure_reason,
              );
            }
          }
        } else {
          console.warn(
            "Account payment failure RPC unavailable:",
            failureResponse.status,
          );
        }
      } catch (error) {
        console.warn("Account payment failure RPC request failed:", error);
      }
    }

    const now = Date.now();

    const bookings = rows.map((booking) => {
      const table = tableById.get(booking.table_id);
      const studio = table ? studioById.get(table.studio_id) : undefined;

      const paymentInProgress =
        booking.status === "pending_payment" &&
        Boolean(booking.payment_init_started_at || booking.payment_id);

      const holdExpired =
        !paymentInProgress &&
        booking.status === "pending_payment" &&
        Boolean(booking.hold_expires_at) &&
        Date.parse(booking.hold_expires_at as string) <= now;

      const studioDevices = studio
        ? devicesByStudio.get(studio.id) ?? []
        : [];

      const doorDevice =
        studioDevices.length === 1 ? studioDevices[0] : null;

      const lastSeenMs = doorDevice?.last_seen_at
        ? Date.parse(doorDevice.last_seen_at)
        : Number.NaN;

      const doorOnline =
        Number.isFinite(lastSeenMs) &&
        lastSeenMs <= now &&
        now - lastSeenMs <= 90_000;

      const bookingOperations =
        operationIdsByBooking.get(booking.id) ?? [];
      const latestOperation = bookingOperations[0] ?? null;

      const bookingLatePaymentOperations =
        latePaymentOperationsByBooking.get(booking.id) ?? [];
      const latestLatePaymentOperation =
        bookingLatePaymentOperations[0] ?? null;

      const latestLatePaymentRefunds = latestLatePaymentOperation
        ? lateRefundsByOperation.get(latestLatePaymentOperation.id) ?? []
        : [];

      const latestLatePaymentRefund =
        latestLatePaymentRefunds[0] ?? null;

      const latePaymentRefundActive =
        bookingLatePaymentOperations.some(
          (operation) =>
            operation.status !== "completed" ||
            operation.metadata?.manual_resolution_required === true,
        );

      const transferUsed = bookingOperations.some(
        (operation) => operation.status === "completed",
      );

      const operationRefunds = latestOperation
        ? refundsByOperation.get(latestOperation.id) ?? []
        : [];

      const latestRefund = operationRefunds[0] ?? null;

      const manualResolutionRequired = bookingOperations.some(
        (operation) =>
          operation.status === "failed" &&
          isManualResolutionRequired(operation.metadata),
      );

      const unresolvedRefund = operationRefunds.some((refund) =>
        isUnresolvedRefundStatus(refund.status),
      );

      const latestOperationIsActive = latestOperation
        ? isActiveTransferStatus(latestOperation.status)
        : false;

      const transferBlocked =
        latestOperationIsActive ||
        manualResolutionRequired ||
        unresolvedRefund ||
        latePaymentRefundActive;

      const sourcePaymentGroupId =
        latestOperation?.source_payment_group_id ??
        booking.payment_group_id;

      const sourcePaymentGroup = sourcePaymentGroupId
        ? paymentGroupById.get(sourcePaymentGroupId)
        : undefined;

      const purchaseAt =
        sourcePaymentGroup?.paid_at ?? booking.created_at;

      const transferDeadlineAt = booking.funding_method === "pass"
        ? null
        : addThirtyDays(purchaseAt);

      const adjustmentPaymentGroupId =
        latestOperation?.adjustment_payment_group_id ?? null;

      const adjustmentPaymentGroup = adjustmentPaymentGroupId
        ? paymentGroupById.get(adjustmentPaymentGroupId)
        : undefined;

      return {
        id: booking.id,
        booking_group_size: booking.booking_request_key
          ? bookingGroupMembersByKey.get(booking.booking_request_key)?.length ?? 1
          : 1,
        booking_group_first_id: booking.booking_request_key
          ? bookingGroupMembersByKey.get(booking.booking_request_key)
              ?.slice()
              .sort((left, right) => left.start_at.localeCompare(right.start_at))[0]?.id ?? booking.id
          : booking.id,
        start_at: booking.start_at,
        end_at: booking.end_at,
        status: booking.status,
        effective_status: holdExpired ? "expired" : booking.status,
        payment_status: booking.payment_status,
        funding_method: booking.funding_method ?? "cash",
        payment_failure_reason: booking.payment_group_id
          ? failureByGroup.get(booking.payment_group_id) ?? null
          : null,
        price_rub: booking.price_rub,
        payment_init_started_at: booking.payment_init_started_at,
        payment_id: booking.payment_id,
        payment_group_id: booking.payment_group_id,
        hold_expires_at: booking.hold_expires_at,
        created_at: booking.created_at,
        table_id: booking.table_id,
        table_name: table?.name ?? "Стол",
        studio_id: table?.studio_id ?? null,
        studio_name: studio?.name ?? "PongLab",
        studio_address: studio?.address ?? null,
        timezone: studio?.timezone || "Europe/Moscow",
        door_controller_available: Boolean(doorDevice),
        door_controller_online: Boolean(doorDevice) && doorOnline,
        door_state: doorDevice?.door_state ?? null,
        door_last_seen_at: doorDevice?.last_seen_at ?? null,

        // Existing transfer metadata.
        transfer_used: transferUsed,
        transfer_blocked: transferBlocked,
        transfer_operation_id: latestOperation?.id ?? null,
        transfer_status: latestOperation?.status ?? null,
        transfer_operation_created_at: latestOperation?.created_at ?? null,
        transfer_operation_updated_at: latestOperation?.updated_at ?? null,
        transfer_completed_at: latestOperation?.completed_at ?? null,
        transfer_expires_at: latestOperation?.expires_at ?? null,
        transfer_manual_resolution_required: manualResolutionRequired,

        transfer_adjustment_payment_group_id: adjustmentPaymentGroupId,
        transfer_adjustment_payment_status:
          adjustmentPaymentGroup?.status ?? null,

        transfer_refund_id: latestRefund?.id ?? null,
        transfer_refund_status: latestRefund?.status ?? null,
        transfer_refund_amount_rub: latestRefund?.amount_rub ?? null,
        transfer_refund_failure_reason: latestRefund?.failure_reason ?? null,

        transfer_purchase_at: booking.funding_method === "pass" ? null : purchaseAt,
        transfer_deadline_at: transferDeadlineAt,

        // Late-payment refund metadata. This is not transfer-refund metadata.
        late_payment_refund_operation_id:
          latestLatePaymentOperation?.id ?? null,
        late_payment_refund_payment_group_id:
          latestLatePaymentOperation?.source_payment_group_id ?? null,
        late_payment_refund_operation_status:
          latestLatePaymentOperation?.status ?? null,
        late_payment_refund_status:
          latestLatePaymentRefund?.status ??
          latestLatePaymentOperation?.status ??
          null,
        late_payment_refund_amount_rub:
          latestLatePaymentRefund?.amount_rub ??
          (typeof latestLatePaymentOperation?.metadata?.refund_amount_rub === "number"
            ? latestLatePaymentOperation.metadata.refund_amount_rub
            : null),
        late_payment_refund_failure_reason:
          latestLatePaymentRefund?.failure_reason ?? null,
        late_payment_refund_active: latePaymentRefundActive,
      };
    });

    return NextResponse.json(
      { bookings },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("Account bookings GET error:", error);

    return errorResponse(
      error instanceof Error
        ? error.message
        : "Не удалось загрузить бронирования.",
      503,
    );
  }
}
