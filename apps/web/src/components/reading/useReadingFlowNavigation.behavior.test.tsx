import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  BrowserRouter,
  Link,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { afterEach, expect, it } from "vitest";
import { useReadingFlowNavigation } from "./useReadingFlowNavigation";

function Reading() {
  const { openChapter, exitReading } = useReadingFlowNavigation();
  return (
    <>
      <button onClick={() => openChapter("chapter-one")}>Chapter one</button>
      <button onClick={() => openChapter("chapter-two")}>Chapter two</button>
      <button onClick={exitReading}>Finish book</button>
    </>
  );
}
function Origin() {
  const location = useLocation();
  return (
    <>
      <h1>{location.pathname}</h1>
      <Link to="/reading?book_id=book">Read book</Link>
    </>
  );
}
function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/reading" element={<Reading />} />
        <Route path="*" element={<Origin />} />
      </Routes>
    </BrowserRouter>
  );
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

it.each(["/library", "/nav"])(
  "skips chapter history and returns to %s",
  async (origin) => {
    window.history.replaceState({ idx: 0 }, "", origin);
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByText("Read book"));
    await user.click(screen.getByText("Chapter one"));
    await user.click(screen.getByText("Chapter two"));
    await user.click(screen.getByText("Finish book"));
    await screen.findByRole("heading", { name: origin });
    expect(window.location.pathname).toBe(origin);
  },
);

it("retains the entry boundary when the chapter route is remounted after reload", async () => {
  window.history.replaceState({ idx: 0 }, "", "/library");
  const user = userEvent.setup();
  const view = render(<App />);
  await user.click(screen.getByText("Read book"));
  await user.click(screen.getByText("Chapter two"));
  view.unmount();
  render(<App />);
  await user.click(screen.getByText("Finish book"));
  await screen.findByRole("heading", { name: "/library" });
});

it("leaves a directly opened book instead of returning to its chapter list", async () => {
  window.history.replaceState({ idx: 0 }, "", "/reading?book_id=book");
  const user = userEvent.setup();
  render(<App />);
  await user.click(screen.getByText("Chapter two"));
  await user.click(screen.getByText("Finish book"));
  await waitFor(() => expect(window.location.pathname).toBe("/nav"));
  expect(screen.getByRole("heading", { name: "/nav" })).toBeInTheDocument();
});
