import {useState} from "react";
import {createRoot} from "react-dom/client";
import {useAiQueueUnreadNotifications} from "../../src/hooks/useAiQueueUnreadNotifications";
import type {AiJob} from "../../src/types";
const jobId="11111111-1111-4111-8111-111111111111";
const libraryId=new URLSearchParams(location.search).get("library") ?? "22222222-2222-4222-8222-222222222222";
function Probe() {
  const [jobs,setJobs]=useState<AiJob[]>([{id:jobId,attemptCount:1,status:"failed",finishedAt:10} as AiJob]);
  const unread=useAiQueueUnreadNotifications(jobs,false,true,libraryId);
  Object.assign(window,{readProbe:{next:()=>setJobs([{id:jobId,attemptCount:2,status:"failed",finishedAt:20} as AiJob]),flush:unread.flushReadBaseline}});
  return <><output>{unread.unreadCount}</output><button onClick={()=>unread.acknowledgeJob(jobId)}>查看</button></>;
}
createRoot(document.getElementById("root")!).render(<Probe/>);
