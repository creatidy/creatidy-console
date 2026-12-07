import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { RouterView } from "../server/router.ts";
import { useNavigationFocus } from "./useNavigationFocus.ts";
import RouterSettings, { type ObserverSaveState } from "./RouterSettings.tsx";

type ReadIntent = "passive" | "retry" | "refresh";

const descriptions: Record<RouterView["status"], string> = {
  unconfigured: "No Router observer connection is saved in this Console.",
  configured:
    "Configured, but not yet observed. Refresh to request a snapshot.",
  connected:
    "Last Router refresh succeeded. Connectivity and freshness are not continuously monitored; observations are not admission guarantees.",
  denied: "Observer access was denied or revoked. Cached facts were cleared.",
  disconnected:
    "Router is disconnected or unavailable. Any retained facts are last known, not current.",
  unsupported:
    "The observer response or contract version is unsupported. Cached facts were cleared.",
  configuration_error:
    "The local Router configuration is invalid or has unsafe permissions.",
};

const summaries: Record<RouterView["status"], string> = {
  unconfigured: "Router observer is not configured.",
  configured: "Router has not been observed yet.",
  connected: "Router observation available.",
  denied: "Router observer access denied; no cached facts shown.",
  disconnected: "Router unavailable; any retained observations are last known.",
  unsupported: "Unsupported Router observation; no cached facts shown.",
  configuration_error: "Check the local Router observer configuration.",
};

const busyInstruction =
  "Router did not queue a refresh. Check Router status if unavailable, then retry the refresh.";

const saveMessages: Record<Exclude<ObserverSaveState, null>, string> = {
  pending: "Saving Router observer settings.",
  saved:
    "Observer settings saved in this Console. Select Refresh Router to verify the connection.",
  conflict:
    "Observer settings changed elsewhere. Review the current connection before editing again.",
  uncertain:
    "Console could not confirm the save. The observer settings may have changed. Check the current connection and use Refresh Router to verify it before editing again.",
};

function staleCount(view: RouterView | null) {
  return (
    view?.facts?.resources.filter((resource) => resource.freshness === "stale")
      .length ?? 0
  );
}

export default function RouterPanel({
  expired,
  saveState,
  setSaveState,
}: {
  expired: () => void;
  saveState: ObserverSaveState;
  setSaveState: Dispatch<SetStateAction<ObserverSaveState>>;
}) {
  const [view, setView] = useState<
    (RouterView & { refreshUnconfirmed: boolean }) | null
  >(null);
  const [activity, setActivity] = useState<ReadIntent | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [factsOpen, setFactsOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const busyAnnouncementPending = useRef(false);
  const lastAnnouncement = useRef("");
  const active = useRef<AbortController | null>(null);
  const navigation = useNavigationFocus(activity === null);
  // Only a previously accepted observation can be mistaken for a new one.
  const uncertainObservation = useRef<string | null>(null);

  async function load(intent: ReadIntent = "passive") {
    if (document.visibilityState !== "visible") return;
    const refresh = intent === "refresh";
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const applicable = () =>
      active.current === controller && document.visibilityState === "visible";
    const request = async (post = false) => {
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), post ? 10000 : 5000);
      const signal = AbortSignal.any([controller.signal, deadline.signal]);
      try {
        const response = await fetch(
          post ? "/api/router/refresh" : "/api/router",
          {
            cache: "no-store",
            signal,
            ...(post
              ? {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: "{}",
                }
              : {}),
          },
        );
        if (!applicable()) return null;
        signal.throwIfAborted();
        if (response.status === 401) {
          navigation.discard();
          setView(null);
          expired();
          controller.abort();
          return null;
        }
        if (post && response.status === 503) {
          busyAnnouncementPending.current = true;
          setRefreshBusy(true);
          await response.body?.cancel();
          return null;
        }
        if (!response.ok) throw new Error();
        if (!post) {
          const result = (await response.json()) as RouterView;
          signal.throwIfAborted();
          return result;
        }
        // The POST result is never a publication source.
        await response.body?.cancel();
        return null;
      } finally {
        clearTimeout(timer);
      }
    };
    navigation.remember();
    setAnnouncement(
      refresh
        ? "Requesting a Router observation."
        : intent === "retry"
          ? "Checking Router status again."
          : "",
    );
    setActivity(intent);
    const announce = (message: string, key = message) => {
      if (busyAnnouncementPending.current) {
        busyAnnouncementPending.current = false;
        setAnnouncement(`${busyInstruction} ${message}`);
      } else if (intent !== "passive" || key !== lastAnnouncement.current) {
        setAnnouncement(message);
      }
      lastAnnouncement.current = key;
    };
    try {
      if (refresh) {
        busyAnnouncementPending.current = false;
        setRefreshBusy(false);
        // Keep the baseline even if the POST is interrupted, or the cache
        // cannot be read afterwards. Only producer evidence can resolve it.
        uncertainObservation.current = view?.observation ?? null;
        try {
          await request(true);
        } catch {
          // A producer observation can outlast the browser's refresh request.
        }
      }
      if (!applicable() || controller.signal.aborted) return;
      const next = await request();
      if (!next || !applicable()) return;
      if (next.observation !== uncertainObservation.current)
        uncertainObservation.current = null;
      const refreshUnconfirmed =
        next.status === "connected" && uncertainObservation.current !== null;
      navigation.remember();
      setView({
        ...next,
        refreshUnconfirmed,
      });
      setReadFailed(false);
      const summary = refreshUnconfirmed
        ? "New Router observation unconfirmed; displaying last-known facts if available."
        : summaries[next.status];
      const stale = staleCount(next);
      announce(
        `${summary}${stale ? " The sample includes resources reported stale." : ""}${next.gap ? ` ${next.gap}` : ""}`,
        JSON.stringify([summary, next.observation, next.gap, stale]),
      );
    } catch {
      if (applicable()) {
        navigation.remember();
        setView(null);
        setReadFailed(true);
        announce("Router status unavailable. Check the Console connection.");
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setActivity(null);
      }
    }
  }
  const reconcile = useEffectEvent((foreground = false) => {
    if (
      foreground ||
      (!active.current &&
        (readFailed ||
          view?.facts ||
          view?.origin ||
          view?.gap ||
          view?.settingsRevision !== undefined))
    )
      void load();
  });
  useEffect(() => {
    reconcile(true);
    const visibility = () => {
      if (document.visibilityState === "visible") {
        reconcile(true);
        return;
      }
      navigation.remember();
      active.current?.abort();
      active.current = null;
      setAnnouncement("");
      setView(null);
      setActivity(null);
    };
    document.addEventListener("visibilitychange", visibility);
    const timer = setInterval(() => reconcile(), 10000);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      active.current?.abort();
      active.current = null;
    };
  }, []);

  const pending = activity === "refresh" || activity === "retry";
  const staleResources = staleCount(view);
  const canRefresh =
    view !== null &&
    view.status !== "unconfigured" &&
    view.status !== "configuration_error";
  return (
    <section aria-labelledby="router-heading" ref={navigation.scope}>
      <h2 id="router-heading" tabIndex={-1} ref={navigation.fallback}>
        Router observer
      </h2>
      <div
        className="visually-hidden"
        role="status"
        aria-label="Router observation status"
      >
        {announcement}
      </div>
      {readFailed && activity === null && (
        <p>
          Console could not retrieve Router status. Check the application
          connection.
        </p>
      )}
      {refreshBusy && (
        <p>
          Your last refresh request was not queued. If you still need a new
          observation, check Router status before trying the refresh again.
        </p>
      )}
      <button
        type="button"
        aria-disabled={pending}
        onClick={() => {
          if (!pending) void load(canRefresh ? "refresh" : "retry");
        }}
      >
        {activity === "refresh"
          ? "Refreshing Router"
          : activity === "retry"
            ? "Checking Router status"
            : canRefresh
              ? "Refresh Router"
              : "Retry Router status"}
      </button>
      <p role="status" aria-label="Router settings save status">
        {view && saveState ? saveMessages[saveState] : ""}
      </p>
      {view && saveState === "uncertain" && activity === null && (
        <button type="button" onClick={() => setSaveState(null)}>
          Dismiss save warning
        </button>
      )}
      {view?.settingsRevision !== undefined && (
        <RouterSettings
          origin={view.origin}
          revision={view.settingsRevision}
          reconcile={() => void load("retry")}
          expired={expired}
          reportSave={setSaveState}
          editBlocked={saveState === "uncertain" || activity === "retry"}
        />
      )}
      {!view || activity !== null ? (
        !readFailed || activity !== null ? (
          <p>Checking connection configuration and session.</p>
        ) : null
      ) : (
        <>
          <p>
            {view.refreshUnconfirmed
              ? "Console could not confirm a new Router observation."
              : descriptions[view.status]}
          </p>
          {view.adminDestination && !view.refreshUnconfirmed ? (
            <p>
              <a
                href={view.adminDestination}
                data-navigation-focus={view.adminDestination}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open Router administration at{" "}
                <code>{view.adminDestination}</code> (new tab)
              </a>
              . Router handles its own sign-in. An existing session may not be
              sent on cross-site arrival; sign in there if requested.
            </p>
          ) : null}
          {(view.last_known || view.refreshUnconfirmed) && (
            <p>Last-known data follows; it may be stale.</p>
          )}
          {view.facts && (
            <div className="router-overview">
              <p>
                Last successful Console refresh:{" "}
                {view.refreshed_at ?? "unknown"}. This is not a producer
                observation timestamp.
              </p>
              <h3>Resources ({view.facts.resource_count})</h3>
              {view.facts.resources.length === 0 ? (
                <p>No resources in this observation.</p>
              ) : (
                <ul className="router-resources">
                  {view.facts.resources.map((resource, index) => (
                    <li key={`${resource.identity.resource_id}-${index}`}>
                      <strong>{resource.identity.model}</strong>
                      <span>
                        {resource.identity.provider} /{" "}
                        {resource.identity.resource_id}
                      </span>
                      <span>
                        Observed enabled: {String(resource.enabled)};
                        availability: {resource.availability}; freshness:{" "}
                        {resource.freshness}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {view.facts.resource_count > view.facts.resources.length && (
                <p>
                  Showing {view.facts.resources.length} of{" "}
                  {view.facts.resource_count} resources.
                </p>
              )}
              <p>Observed state is not a live admission guarantee.</p>
            </div>
          )}
          {staleResources > 0 && (
            <p>
              Resources reported stale at the last observation: {staleResources}{" "}
              in the displayed sample.
            </p>
          )}
        </>
      )}
      {view && activity === null && (
        <details>
          <summary>Connection and observation details</summary>
          {view.origin && (
            <p>
              Configured origin: <code>{view.origin}</code>. This is not a
              verified producer instance identity.
            </p>
          )}
          {!view.adminDestination || view.refreshUnconfirmed ? (
            <p>
              Router administration link unavailable. It requires confirmed
              local administration, a successful observer refresh, and distinct
              Console and Router hostnames.
            </p>
          ) : null}
          {view.gap && <p>{view.gap}</p>}
          {view.facts && (
            <p>
              Sources: {view.facts.source_count}; discoveries:{" "}
              {view.facts.discovery_count}.
            </p>
          )}
        </details>
      )}
      {view?.facts && (
        <details
          open={factsOpen}
          onToggle={(event) => setFactsOpen(event.currentTarget.open)}
        >
          <summary data-navigation-focus="router-observations">
            Inspect Router observations
          </summary>
          {activity === null && (
            <>
              <h3>Resources</h3>
              {view.facts.resource_count > view.facts.resources.length && (
                <p>
                  Showing {view.facts.resources.length} of{" "}
                  {view.facts.resource_count} resources; remaining entries are
                  omitted.
                </p>
              )}
              {view.facts.resources.length === 0 ? (
                <p>No resources in this observation.</p>
              ) : (
                <ul>
                  {view.facts.resources.map((resource, index) => (
                    <li key={`${resource.identity.resource_id}-${index}`}>
                      <strong>{resource.identity.resource_id}</strong>
                      <br />
                      Channel: {resource.identity.channel}; variant:{" "}
                      {resource.identity.variant ?? "unknown"}; entitlement:{" "}
                      {resource.identity.entitlement}.
                      <br />
                      Freshness: {resource.freshness}; observed:{" "}
                      {resource.observed_at ?? "unknown"}; health:{" "}
                      {resource.health ?? "unknown"}; availability:{" "}
                      {resource.availability}.
                      <br />
                      Origin: {resource.origin}; enabled:{" "}
                      {String(resource.enabled)}; worker connected:{" "}
                      {resource.worker_connected === null
                        ? "unknown"
                        : String(resource.worker_connected)}
                      .
                      {resource.quota_count === 0 ? (
                        <p>No quota facts reported.</p>
                      ) : (
                        <>
                          {resource.quota_count > resource.quotas.length && (
                            <p>
                              Showing {resource.quotas.length} of{" "}
                              {resource.quota_count} quota facts; remaining
                              entries are omitted.
                            </p>
                          )}
                          <ul>
                            {resource.quotas.map((quota, quotaIndex) => (
                              <li key={quotaIndex}>
                                {quota.resource} / {quota.kind}; observation:{" "}
                                {quota.observation_class}; used:{" "}
                                {quota.used_percent === null
                                  ? "unknown"
                                  : `${quota.used_percent}%`}
                                ; remaining:{" "}
                                {quota.remaining_percent === null
                                  ? "unknown"
                                  : `${quota.remaining_percent}%`}
                                ; duration:{" "}
                                {quota.duration_seconds === null
                                  ? "unknown"
                                  : quota.duration_seconds ===
                                      "out_of_display_range"
                                    ? "outside display range"
                                    : `${quota.duration_seconds} seconds`}
                                ; resets: {quota.resets_at ?? "unknown"}.
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <h3>Sources</h3>
              {view.facts.source_count > view.facts.sources.length && (
                <p>
                  Showing {view.facts.sources.length} of{" "}
                  {view.facts.source_count} sources; remaining entries are
                  omitted.
                </p>
              )}
              {view.facts.sources.length === 0 ? (
                <p>No sources in this observation.</p>
              ) : (
                <ul>
                  {view.facts.sources.map((source, index) => (
                    <li key={`${source.source_id}-${index}`}>
                      <strong>{source.source_id}</strong>: inventory{" "}
                      {source.inventory_freshness}; observed{" "}
                      {source.inventory_observed_at ?? "unknown"}; worker
                      connected{" "}
                      {source.worker_connected === null
                        ? "unknown"
                        : String(source.worker_connected)}
                      .
                    </li>
                  ))}
                </ul>
              )}
              <h3>Discoveries</h3>
              {view.facts.discovery_count > view.facts.discoveries.length && (
                <p>
                  Showing {view.facts.discoveries.length} of{" "}
                  {view.facts.discovery_count} discoveries; remaining entries
                  are omitted.
                </p>
              )}
              {view.facts.discoveries.length === 0 ? (
                <p>No discoveries in this observation.</p>
              ) : (
                <ul>
                  {view.facts.discoveries.map((discovery, index) => (
                    <li
                      key={`${discovery.source_id}-${discovery.model}-${index}`}
                    >
                      <strong>
                        {discovery.source_id} / {discovery.model}
                      </strong>
                      : {discovery.state}; reason{" "}
                      {discovery.reason ?? "unknown"}; observed{" "}
                      {discovery.observed_at ?? "unknown"}; lifecycle{" "}
                      {discovery.lifecycle ?? "unknown"}.
                    </li>
                  ))}
                </ul>
              )}
              <p>
                Freshness was reported by Router at the last refresh and may
                have aged. Observation timestamps belong to individual producer
                facts; the observer contract supplies no overall snapshot
                timestamp or verified instance identity.
              </p>
            </>
          )}
        </details>
      )}
    </section>
  );
}
