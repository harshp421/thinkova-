import { Suspense } from "react";
import { BatchWorkspace } from "./Workspace";
export default function Page() {
  return (
    <Suspense>
      <BatchWorkspace />
    </Suspense>
  );
}
