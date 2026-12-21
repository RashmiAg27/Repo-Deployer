"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { io } from "socket.io-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Github } from "lucide-react";
import { Fira_Code } from "next/font/google";
import axios from "axios";

const socket = io("http://localhost:9002");

const firaCode = Fira_Code({ subsets: ["latin"] });

type BuildEvent = { id: string; type: string; log: string };

const STORAGE_KEY = "active-deployment";

// Redis stream ids look like "<ms>-<seq>", compare numerically
const compareIds = (a: string, b: string) => {
  const [aMs, aSeq] = a.split("-").map(Number);
  const [bMs, bSeq] = b.split("-").map(Number);
  return aMs - bMs || aSeq - bSeq;
};

export default function Home() {
  const [repoURL, setURL] = useState<string>("");

  const [logs, setLogs] = useState<BuildEvent[]>([]);

  const [loading, setLoading] = useState(false);

  const [projectId, setProjectId] = useState<string | undefined>();
  const [deploymentId, setDeploymentId] = useState<string | undefined>();
  const [deployPreviewURL, setDeployPreviewURL] = useState<
    string | undefined
  >();

  const logContainerRef = useRef<HTMLElement>(null);
  const lastEventIdRef = useRef<string | undefined>();
  const deploymentIdRef = useRef<string | undefined>();

  const isValidURL: [boolean, string | null] = useMemo(() => {
    if (!repoURL || repoURL.trim() === "") return [false, null];
    const regex = new RegExp(
      /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^\/]+)\/([^\/]+)(?:\/)?$/
    );
    return [regex.test(repoURL), "Enter valid Github Repository URL"];
  }, [repoURL]);

  const handleClickDeploy = useCallback(async () => {
    setLoading(true);

    const { data } = await axios.post(`http://localhost:9000/project`, {
      gitURL: repoURL,
      slug: projectId,
    });

    if (data && data.data) {
      const { projectSlug, deploymentId: newDeploymentId, url } = data.data;
      setProjectId(projectSlug);
      setDeployPreviewURL(url);
      setDeploymentId(newDeploymentId);
      setLogs([]);
      lastEventIdRef.current = undefined;
      deploymentIdRef.current = newDeploymentId;
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ deploymentId: newDeploymentId, projectSlug, url })
      );

      console.log(`Subscribing to logs:${newDeploymentId}`);
      socket.emit("subscribe", { deploymentId: newDeploymentId });
    }
  }, [projectId, repoURL]);

  const handleSocketIncommingMessage = useCallback((message: string) => {
    let event: BuildEvent;
    try {
      event = JSON.parse(message);
    } catch {
      return;
    }
    if (!event.id) return;

    setLogs((prev) => {
      // Replay and live pushes can overlap: drop duplicates, keep stream order
      if (prev.some((e) => e.id === event.id)) return prev;
      return [...prev, event].sort((a, b) => compareIds(a.id, b.id));
    });

    const last = lastEventIdRef.current;
    if (!last || compareIds(event.id, last) > 0) {
      lastEventIdRef.current = event.id;
    }
    if (event.type === "done" || event.type === "failed") setLoading(false);
    logContainerRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);

  // Restore an in-progress or finished deployment after a page refresh
  useEffect(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return;
    try {
      const { deploymentId: id, projectSlug, url } = JSON.parse(saved);
      setDeploymentId(id);
      setProjectId(projectSlug);
      setDeployPreviewURL(url);
      deploymentIdRef.current = id;
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  }, []);

  useEffect(() => {
    // "connect" fires on first connect and after every reconnect,
    // so a dropped socket resumes from the last event it saw
    const resubscribe = () => {
      if (!deploymentIdRef.current) return;
      socket.emit("subscribe", {
        deploymentId: deploymentIdRef.current,
        lastEventId: lastEventIdRef.current,
      });
    };

    socket.on("connect", resubscribe);
    socket.on("message", handleSocketIncommingMessage);
    if (socket.connected) resubscribe();

    return () => {
      socket.off("connect", resubscribe);
      socket.off("message", handleSocketIncommingMessage);
    };
  }, [handleSocketIncommingMessage, deploymentId]);

  return (
    <main className="flex justify-center items-center h-[100vh]">
      <div className="w-[600px]">
        <span className="flex justify-start items-center gap-2">
          <Github className="text-5xl" />
          <Input
            disabled={loading}
            value={repoURL}
            onChange={(e) => setURL(e.target.value)}
            type="url"
            placeholder="Github URL"
          />
        </span>
        <Button
          onClick={handleClickDeploy}
          disabled={!isValidURL[0] || loading}
          className="w-full mt-3"
        >
          {loading ? "In Progress" : "Deploy"}
        </Button>
        {deployPreviewURL && (
          <div className="mt-2 bg-slate-900 py-4 px-2 rounded-lg">
            <p>
              Preview URL{" "}
              <a
                target="_blank"
                className="text-sky-400 bg-sky-950 px-3 py-2 rounded-lg"
                href={deployPreviewURL}
              >
                {deployPreviewURL}
              </a>
            </p>
          </div>
        )}
        {logs.length > 0 && (
          <div
            className={`${firaCode.className} text-sm text-green-500 logs-container mt-5 border-green-500 border-2 rounded-lg p-4 h-[300px] overflow-y-auto`}
          >
            <pre className="flex flex-col gap-1">
              {logs.map((event, i) => (
                <code
                  ref={logs.length - 1 === i ? logContainerRef : undefined}
                  key={event.id}
                  className={event.type === "failed" ? "text-red-500" : undefined}
                >{`> ${event.log}`}</code>
              ))}
            </pre>
          </div>
        )}
      </div>
    </main>
  );
}
