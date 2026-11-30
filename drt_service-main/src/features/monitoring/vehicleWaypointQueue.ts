import type { VehicleMarker } from "@/types/monitoring";

// 운전자 앱 5초 수집 / 10초 배치 업로드 기준 동적 페이싱 상수
export const WAYPOINT_UPLOAD_WINDOW_MS = 10_000;
export const WAYPOINT_MIN_STEP_MS = 2_500;
export const WAYPOINT_MAX_STEP_MS = 5_000;
export const WAYPOINT_SINGLE_MIN_STEP_MS = 500;
export const WAYPOINT_MAX_QUEUE_SIZE = 6;

export interface QueuedWaypoint {
  vehicle: VehicleMarker;
  durationMs: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isValidWaypoint(vehicle: VehicleMarker): boolean {
  return (
    typeof vehicle.vehicle_id === "string" &&
    vehicle.vehicle_id.length > 0 &&
    Number.isFinite(Number(vehicle.gps_x)) &&
    Number.isFinite(Number(vehicle.gps_y)) &&
    Number.isFinite(Number(vehicle.oper_dtm))
  );
}

/**
 * 배치 개수 및 현재 큐 길이에 따라 1스텝 이동 시간(ms)을 계산합니다.
 * - 2건 배치: 10000 / 2 = 5000ms (5s + 5s = 10s 연속 주행)
 * - 3건 배치: 10000 / 3 ≈ 3333ms (3.33s × 3 = 10s 연속 주행)
 * - 4건 이상 누적: 최소 2500ms로 가속해 자연스럽게 실시간 따라잡기
 * - 단건(1건) 유입: 직전 oper_dtm과의 간격이 유효하면(0.5s~5s) 그 간격을 사용
 */
export function computeDynamicStepDurationMs(
  totalPending: number,
  batchSize: number,
  singleOperDtmDeltaMs?: number
): number {
  if (
    batchSize === 1 &&
    totalPending === 1 &&
    singleOperDtmDeltaMs !== undefined &&
    Number.isFinite(singleOperDtmDeltaMs) &&
    singleOperDtmDeltaMs >= WAYPOINT_SINGLE_MIN_STEP_MS &&
    singleOperDtmDeltaMs <= WAYPOINT_MAX_STEP_MS
  ) {
    return Math.round(singleOperDtmDeltaMs);
  }

  const count = Math.max(1, totalPending);
  return clamp(
    Math.round(WAYPOINT_UPLOAD_WINDOW_MS / count),
    WAYPOINT_MIN_STEP_MS,
    WAYPOINT_MAX_STEP_MS
  );
}

/**
 * 차량별 FIFO 웨이포인트 큐 (Bounded Queue).
 * - oper_dtm 오름차순 정렬 및 중복/과거 패킷 필터링
 * - 최대 WAYPOINT_MAX_QUEUE_SIZE건으로 상한을 두어 메모리 누수 및 지연 폭증 방지
 */
export class VehicleWaypointQueue {
  private readonly queues = new Map<string, QueuedWaypoint[]>();
  private readonly lastQueuedOperDtm = new Map<string, number>();

  enqueue(
    incoming: VehicleMarker[],
    currentVehicles: Record<string, VehicleMarker> = {}
  ): string[] {
    const grouped = new Map<string, VehicleMarker[]>();
    for (const vehicle of incoming) {
      if (!isValidWaypoint(vehicle)) continue;
      const list = grouped.get(vehicle.vehicle_id);
      if (list) {
        list.push(vehicle);
      } else {
        grouped.set(vehicle.vehicle_id, [vehicle]);
      }
    }

    const updatedVehicleIds: string[] = [];

    for (const [vehicleId, items] of grouped.entries()) {
      // 시간순(FIFO) 재생을 위해 oper_dtm 오름차순 정렬
      items.sort((a, b) => Number(a.oper_dtm) - Number(b.oper_dtm));

      const currentOperDtm = Number(currentVehicles[vehicleId]?.oper_dtm);
      const trackedOperDtm = this.lastQueuedOperDtm.get(vehicleId);
      let highWaterMark = Number.isFinite(currentOperDtm) ? currentOperDtm : -Infinity;
      if (trackedOperDtm !== undefined && trackedOperDtm > highWaterMark) {
        highWaterMark = trackedOperDtm;
      }

      const fresh: VehicleMarker[] = [];
      for (const item of items) {
        const ts = Number(item.oper_dtm);
        // 이미 큐에 넣었거나 렌더링한 시각보다 과거/동일한 패킷은 제외 (최초 1건은 허용)
        if (ts > highWaterMark) {
          fresh.push(item);
          highWaterMark = ts;
        }
      }

      if (fresh.length === 0) continue;

      const queue = this.queues.get(vehicleId) ?? [];
      const prevOperDtm =
        queue.length > 0
          ? Number(queue[queue.length - 1].vehicle.oper_dtm)
          : Number.isFinite(currentOperDtm)
            ? currentOperDtm
            : undefined;
      const singleDelta =
        fresh.length === 1 && prevOperDtm !== undefined
          ? Number(fresh[0].oper_dtm) - prevOperDtm
          : undefined;

      const projectedTotal = Math.min(
        WAYPOINT_MAX_QUEUE_SIZE,
        queue.length + fresh.length
      );
      const stepDurationMs = computeDynamicStepDurationMs(
        projectedTotal,
        fresh.length,
        singleDelta
      );

      // 큐가 3건 이상 쌓여 따라잡기가 필요하면 기존 대기 항목도 가속
      if (projectedTotal >= 3) {
        for (const existing of queue) {
          existing.durationMs = Math.min(existing.durationMs, stepDurationMs);
        }
      }

      for (const item of fresh) {
        queue.push({ vehicle: item, durationMs: stepDurationMs });
      }

      // 메모리 및 지연 상한 유지: 초과 시 가장 오래된 항목부터 drop
      if (queue.length > WAYPOINT_MAX_QUEUE_SIZE) {
        queue.splice(0, queue.length - WAYPOINT_MAX_QUEUE_SIZE);
      }

      this.queues.set(vehicleId, queue);
      this.lastQueuedOperDtm.set(vehicleId, highWaterMark);
      updatedVehicleIds.push(vehicleId);
    }

    return updatedVehicleIds;
  }

  dequeue(vehicleId: string): QueuedWaypoint | undefined {
    const queue = this.queues.get(vehicleId);
    if (!queue || queue.length === 0) return undefined;
    const next = queue.shift();
    if (queue.length === 0) {
      this.queues.delete(vehicleId);
    }
    return next;
  }

  size(vehicleId: string): number {
    return this.queues.get(vehicleId)?.length ?? 0;
  }

  clearVehicle(vehicleId: string): void {
    this.queues.delete(vehicleId);
    this.lastQueuedOperDtm.delete(vehicleId);
  }

  clearAll(): void {
    this.queues.clear();
    this.lastQueuedOperDtm.clear();
  }

  /**
   * 백그라운드 탭 복귀 시 쌓인 과거 좌표를 버리고 차량별 최신 1건만 꺼내 즉시 스냅할 수 있게 반환합니다.
   */
  collapseToLatest(): VehicleMarker[] {
    const latest: VehicleMarker[] = [];
    for (const [vehicleId, queue] of this.queues.entries()) {
      if (queue.length > 0) {
        latest.push(queue[queue.length - 1].vehicle);
      }
      this.queues.delete(vehicleId);
    }
    return latest;
  }
}
