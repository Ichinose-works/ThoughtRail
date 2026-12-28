import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

it("retains pre-mount launch requests through StrictMode cleanup and delivers each once", async () => {
  let resolve!: (value: unknown) => void;
  const pending = new Promise((yes) => { resolve = yes; });
  mocks.listen.mockResolvedValue(() => undefined);
  mocks.invoke.mockReturnValueOnce(pending).mockResolvedValue([]);
  const { receiveLaunchRequests } = await import("./launchRequests");
  const first = vi.fn(async () => undefined), second = vi.fn(async () => undefined);
  const dispose = receiveLaunchRequests(first);
  await Promise.resolve();
  dispose();
  const disposeSecond = receiveLaunchRequests(second);
  resolve([{ id: "request", arguments: ["ThoughtRail"], error: null }]);
  await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(1));
  expect(first).not.toHaveBeenCalled();
  const listener = mocks.listen.mock.calls[0][1];
  await listener();
  expect(second).toHaveBeenCalledTimes(1);
  disposeSecond();
});
