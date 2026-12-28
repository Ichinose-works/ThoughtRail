// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const invoke=vi.hoisted(()=>vi.fn());
vi.mock("@tauri-apps/api/core",()=>({invoke}));
const minimized=vi.hoisted(()=>({value:false}));
vi.mock("./windowVisibility",()=>({WINDOW_CONCEALED_EVENT:"test-concealed",watchWindowConcealment:()=>Promise.resolve(),windowConcealed:()=>minimized.value||document.visibilityState==="hidden"}));
import { startResponsivenessProbe } from "./diagnostics";
let time=0, visible=true;let stop:()=>void=()=>undefined;
beforeEach(()=>{vi.useFakeTimers();vi.stubGlobal("__TAURI_INTERNALS__",{});vi.spyOn(performance,"now").mockImplementation(()=>time);vi.spyOn(document,"visibilityState","get").mockImplementation(()=>visible?"visible":"hidden");time=0;visible=true;minimized.value=false;invoke.mockClear();invoke.mockResolvedValue(undefined);});
afterEach(()=>{stop();vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
it("reports a visible timer gap separately and treats resume as unsampled",()=>{
 stop=startResponsivenessProbe();time=1400;vi.advanceTimersByTime(1000);
 expect(invoke.mock.calls[0]).toEqual(["record_frontend_timing",{input:expect.objectContaining({operation:"ui.heartbeat",elapsedMs:400,observation:"visible_gap"})}]);
 visible=false;document.dispatchEvent(new Event("visibilitychange"));time=5400;vi.advanceTimersByTime(1000);expect(invoke).toHaveBeenCalledTimes(1);
 visible=true;document.dispatchEvent(new Event("visibilitychange"));time=9400;vi.advanceTimersByTime(1000);expect(invoke.mock.calls[1][1].input.observation).toBe("not_sampled_resume");
 stop();time+=9000;vi.advanceTimersByTime(3000);expect(invoke).toHaveBeenCalledTimes(2);
});
it("does not count a stall while the window is minimized, though WebView2 still calls the page visible",()=>{
 stop=startResponsivenessProbe();
 minimized.value=true;document.dispatchEvent(new Event("test-concealed"));time=3100;vi.advanceTimersByTime(1000);expect(invoke).not.toHaveBeenCalled();
 minimized.value=false;document.dispatchEvent(new Event("test-concealed"));time=6200;vi.advanceTimersByTime(1000);
 expect(invoke.mock.calls[0][1].input.observation).toBe("not_sampled_resume");
 time=8300;vi.advanceTimersByTime(1000);expect(invoke.mock.calls[1][1].input).toEqual(expect.objectContaining({elapsedMs:1100,observation:"visible_gap"}));
});
it("reports a very long visible gap for the native probe to judge, not as a resume",()=>{
 stop=startResponsivenessProbe();time=17000;vi.advanceTimersByTime(1000);
 expect(invoke.mock.calls[0][1].input).toEqual(expect.objectContaining({elapsedMs:16000,observation:"visible_long_gap"}));
});
it("aggregates healthy coverage without reporting each tick or surviving remount disposal",()=>{
 stop=startResponsivenessProbe();for(let n=0;n<59;n++){time+=1000;vi.advanceTimersByTime(1000);}expect(invoke).not.toHaveBeenCalled();
 time+=1000;vi.advanceTimersByTime(1000);expect(invoke.mock.calls[0][1].input.observation).toBe("visible_60_ticks");
 stop();stop=startResponsivenessProbe();time+=1400;vi.advanceTimersByTime(1000);expect(invoke).toHaveBeenCalledTimes(2);
});
