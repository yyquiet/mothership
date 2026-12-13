import { Context } from "@deepseek-ai/cordis";
import type { AnyElysia } from "elysia";

type Stop = () => void | Promise<unknown>;
/** Construction can register routes and cleanup, but timers wait until every required service exists. */
interface Lifecycle {
  mount(...routes: AnyElysia[]): void;
  close(stop: Stop): void;
  every(ms: number, job: () => Promise<unknown>): void;
}

/** Adapt explicit, typed module factories to Cordis dependency checks and owned effects. */
export function businessHost() {
  const root = new Context();
  const routes: AnyElysia[] = [];
  const workers: (() => Stop)[] = [];
  const fibers = new Map<string, Stop>();
  const failures: unknown[] = [];
  const loaded = new Map<string, boolean>();
  let stopped: Promise<void> | undefined;
  let started = false;
  const service = (key: string) => "mothership." + key;
  async function install<T>(
    name: string,
    requires: string[],
    create: () => T,
    configure?: (value: T, life: Lifecycle) => void | Promise<void>,
  ): Promise<T> {
    if (started || stopped || fibers.has(name)) throw Error("Cannot register " + name);
    const pending: AnyElysia[] = [];
    const jobs: (() => Stop)[] = [];
    let ready: { value: T } | undefined, failure: unknown;
    const fiber = await root.plugin({
      name,
      inject: requires.map(service),
      async apply(ctx) {
        try {
          const value = create();
          await configure?.(value, {
            mount(...items) {
              pending.push(...items);
            },
            close(stop) {
              ctx.effect(() => async () => {
                try {
                  await stop();
                } catch (error) {
                  failures.push(error);
                }
              });
            },
            every(ms, job) {
              jobs.push(() => {
                let active: Promise<void> | undefined;
                const timer = setInterval(() => {
                  if (!active)
                    active = Promise.resolve()
                      .then(job)
                      .then(
                        () => {},
                        () => {
                          console.warn("%s reconciliation will retry", name);
                        },
                      )
                      .finally(() => {
                        active = undefined;
                      });
                }, ms);
                timer.unref();
                return () => {
                  clearInterval(timer);
                  return active;
                };
              });
            },
          });
          ctx.provide(service(name), true);
          ready = { value };
        } catch (error) {
          failure = error;
        }
      },
    });
    if (!ready) {
      await fiber.dispose();
      throw failure ?? Error(name + " requires " + requires.join(", "));
    }
    routes.push(...pending);
    workers.push(...jobs);
    loaded.set(name, ready.value != null);
    fibers.set(name, () => fiber.dispose());
    return ready.value;
  }
  const drains: Stop[] = [];
  async function shutdown() {
    await Promise.all(drains.map((stop) => stop()));
    for (const dispose of [...fibers.values()].reverse()) await dispose();
    await root.fiber.dispose();
    if (failures.length) throw failures[0];
  }
  return {
    routes,
    modules: () => new Map(loaded),
    install,
    start() {
      if (started || stopped) throw Error("Host already started or closed");
      started = true;
      for (const run of workers) drains.push(run());
    },
    close: () => (stopped ??= shutdown()),
  };
}
