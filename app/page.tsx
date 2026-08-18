import { getCurrentActor } from "./current-user";
import { PointCloudStudio } from "./PointCloudStudio";

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await getCurrentActor();

  if (!user) {
    return <main className="access-denied"><div><span>CANOPY</span><h1>Access is not enabled</h1><p>Your account is signed in but does not have an active Canopy role. Ask an administrator to enable it.</p><a href="/signout-with-chatgpt?return_to=/">Sign out</a></div></main>;
  }

  return (
    <PointCloudStudio
      currentUser={{ userId: user.userId, name: user.displayName, email: user.email, role: user.role, isPreview: user.isPreview }}
    />
  );
}
