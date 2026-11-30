"use client";

import { useEffect, useRef, useState } from "react";
import { Client, type IMessage, type StompSubscription } from "@stomp/stompjs";
import { z } from "zod";
import type { VehicleEventType, VehicleMarker } from "@/types/monitoring";

// 서버에서 오는 eventType(end, 대소문자 무관) 정규화 (운행 시작은 신규 차량 수신으로 추론)
function normalizeEventType(raw: unknown): VehicleEventType | undefined {
    if (typeof raw !== "string") return undefined;
    return raw.trim().toLowerCase() === "end" ? "end" : undefined;
}

// 숫자 또는 숫자 문자열을 유한 number로 정규화 (null/빈 문자열은 undefined 처리해 0 오변환 방지)
function parseFiniteNumber(raw: unknown): number | undefined {
    if (raw == null) return undefined;
    if (typeof raw === "string" && raw.trim() === "") return undefined;
    const num = Number(raw);
    return Number.isFinite(num) ? num : undefined;
}

const optionalFiniteNumber = z.preprocess(
    (val) => (val == null || (typeof val === "string" && val.trim() === "") ? undefined : parseFiniteNumber(val) ?? val),
    z.number().finite().optional()
);

const rawVehicleLocationSchema = z
    .object({
        vehicle_id: z.preprocess(
            (val) => (typeof val === "number" ? String(val) : val),
            z.string().trim().min(1)
        ),
        vehicle_no: z.string().nullish(),
        route_id: z.string().nullish(),
        route_nm: z.string().nullish(),
        gps_x: optionalFiniteNumber,
        gps_y: optionalFiniteNumber,
        oper_dtm: optionalFiniteNumber,
        heading: optionalFiniteNumber,
        speed: optionalFiniteNumber,
        eventType: z.unknown().optional(),
        event_type: z.unknown().optional(),
    })
    .superRefine((data, ctx) => {
        const eventType = normalizeEventType(data.eventType ?? data.event_type);
        if (eventType === "end") return;

        if (data.gps_x === undefined || Math.abs(data.gps_x) > 180) {
            ctx.addIssue({ code: "custom", path: ["gps_x"], message: "Invalid longitude" });
        }
        if (data.gps_y === undefined || Math.abs(data.gps_y) > 90) {
            ctx.addIssue({ code: "custom", path: ["gps_y"], message: "Invalid latitude" });
        }
        if (data.oper_dtm === undefined) {
            ctx.addIssue({ code: "custom", path: ["oper_dtm"], message: "Invalid oper_dtm" });
        }
    })
    .transform((data): VehicleMarker => {
        const eventType = normalizeEventType(data.eventType ?? data.event_type);
        return {
            ...(eventType ? { eventType } : {}),
            ...(data.route_id ? { route_id: data.route_id } : {}),
            ...(data.route_nm !== undefined ? { route_nm: data.route_nm } : {}),
            vehicle_id: data.vehicle_id,
            vehicle_no: data.vehicle_no ?? "",
            gps_x: data.gps_x ?? 0,
            gps_y: data.gps_y ?? 0,
            oper_dtm: data.oper_dtm ?? 0,
            heading: data.heading ?? 0,
            speed: data.speed ?? 0,
        };
    });

/**
 * STOMP 메시지 본문(단일 JSON 객체 또는 JSON 배열)을 검증·정규화해 VehicleMarker[]로 반환합니다.
 * 배치 중 일부 항목이 오염되어도 유효한 항목은 드롭하지 않고 격리 처리합니다.
 */
export function parseVehicleLocationMessage(body: string): VehicleMarker[] {
    const parsed: unknown = JSON.parse(body);
    const rawList: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
    const vehicles: VehicleMarker[] = [];

    for (const item of rawList) {
        const result = rawVehicleLocationSchema.safeParse(item);
        if (result.success) {
            vehicles.push(result.data);
        } else if (process.env.NODE_ENV !== "production") {
            console.warn("[STOMP] Dropped invalid vehicle payload item:", result.error.issues);
        }
    }

    return vehicles;
}

export type StompConnectionStatus =
    | "idle" // 비활성 상태
    | "connecting" // 연결 시도 중
    | "connected" // 연결됨
    | "disconnected" // 연결 끊김
    | "error";

export interface UseVehicleLocationStompOptions {
    brokerURL?: string;          // 예: process.env.NEXT_PUBLIC_WS_URL
    topic?: string;              // 예: "/topic/vehicle/location"
    enabled?: boolean;           // 기본값 true
    onVehicles: (vehicles: VehicleMarker[]) => void;
    onConnected?: () => void;    // 연결/재연결 직후 REST 스냅샷 재동기화 훅
}

export function useVehicleLocationStomp({
    brokerURL,
    topic,
    enabled = true,
    onVehicles,
    onConnected,
}: UseVehicleLocationStompOptions) {
    const [status, setStatus] = useState<StompConnectionStatus>("idle");

    // 1) 콜백을 ref에 담아 useEffect 재실행(불필요한 소켓 재연결) 방지
    const onVehiclesRef = useRef(onVehicles);
    const onConnectedRef = useRef(onConnected);

    useEffect(() => {
        onVehiclesRef.current = onVehicles;
        onConnectedRef.current = onConnected;
    }, [onVehicles, onConnected]);

    // 2) STOMP 연결 및 구독 수명주기 관리
    useEffect(() => {
        if (!enabled || !brokerURL || !topic) return;

        let active = true;
        let subscription: StompSubscription | null = null;

        const client = new Client({
            brokerURL,
            reconnectDelay: 3000,
            heartbeatIncoming: 10000,
            heartbeatOutgoing: 10000,
            debug:
                process.env.NODE_ENV === "production"
                    ? () => { }
                    : (msg) => console.debug("[STOMP]", msg),

            beforeConnect: () => {
                if (active) setStatus("connecting");
            },

            onConnect: () => {
                if (!active) return;
                setStatus("connected");

                subscription = client.subscribe(topic, (message: IMessage) => {
                    if (!active) return;
                    try {
                        const vehicles = parseVehicleLocationMessage(message.body);
                        if (vehicles.length > 0) {
                            onVehiclesRef.current(vehicles);
                        }
                    } catch (error) {
                        console.error("[STOMP] Failed to parse vehicle message:", error);
                    }
                });

                onConnectedRef.current?.();
            },

            onWebSocketClose: () => {
                if (active) setStatus("disconnected");
            },

            onStompError: (frame) => {
                console.error("[STOMP] Broker error:", frame.headers["message"]);
                if (active) setStatus("error");
            },
        });

        client.activate();

        // 3) 언마운트 / React 19 StrictMode 이중 마운트 대비 정리
        return () => {
            active = false;
            subscription?.unsubscribe();
            subscription = null;
            void client.deactivate();
        };
    }, [brokerURL, topic, enabled]);

    // 비활성 상태일 때는 effect 안에서 setState 안 때리고 바로 "idle" 반환
    const connectionStatus: StompConnectionStatus =
        !enabled || !brokerURL || !topic ? "idle" : status;

    return { status: connectionStatus };
}