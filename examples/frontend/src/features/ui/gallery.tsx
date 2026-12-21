import { toast } from "sonner";
import { ActionProvider, type ActionRunner } from "@/features/ui/actions";
import { FormHostProvider } from "@/features/ui/blocks";
import { CardView } from "@/features/ui/card";
import { PanelView } from "@/features/ui/panel";
import type { CardSpec, PanelSpec } from "@/features/ui/spec";

const days = Array.from({ length: 29 }, (_, i) => ({
  x: `09/${String(i + 1).padStart(2, "0")}`,
  y: [
    38, 120, 62, 8, 4, 170, 90, 54, 30, 96, 130, 22, 6, 190, 70, 48, 110, 60, 12, 200, 80, 40, 120,
    66, 5, 140, 96, 50, 78,
  ][i],
}));
const miles = Array.from({ length: 28 }, (_, i) => ({
  x: `08/${String(i + 1).padStart(2, "0")}`,
  y: [
    0, 3.2, 0, 1.5, 3.8, 0, 0, 4.9, 0, 1.6, 0, 3.7, 0, 4.4, 0, 3.4, 0, 3.9, 0, 3.1, 0, 4.8, 0, 2.8,
    0, 3.6, 0, 4.1,
  ][i],
}));

export const CARDS: CardSpec[] = [
  {
    id: "g-flight",
    kind: "approval",
    icon: "plane",
    title: "United",
    description: "SFO 7:05 AM → 1:40 PM MEX",
    meta: "Fri Oct 2",
    status: { label: "Nonstop", tone: "neutral" },
    blocks: [
      {
        type: "kv",
        rows: [
          { label: "Passenger", value: "Julian Reyes" },
          { label: "Round trip, Main cabin", value: "$356.00" },
          { label: "Seat 14A, window", value: "Free" },
          { label: "Estimated tax", value: "$56.00", muted: true, divider: true },
        ],
      },
    ],
    footer: "VISA •••• 4242",
    actions: [
      {
        id: "book",
        label: "Book Flight $412.00",
        message: "Approved: book the flight.",
        sensitive: true,
        confirm: {
          title: "Book this flight?",
          body: "$412.00 will be charged to the Visa ending 4242.",
          confirmLabel: "Book Flight",
        },
      },
    ],
    dismissible: true,
  },
  {
    id: "g-quotes",
    kind: "info",
    title: "Home insurance quotes",
    blocks: [
      {
        type: "table",
        columns: [
          { key: "i", label: "Insurer" },
          { key: "y", label: "Yearly", align: "right" },
          { key: "d", label: "Deductible", align: "right" },
          { key: "s", label: "You save", align: "right" },
        ],
        rows: [
          { i: "State Farm", y: "$2,140", d: "$1,000", s: "Current Plan" },
          { i: "Lemonade", y: "$1,712", d: "$1,000", s: "$428" },
          { i: "Progressive", y: "$1,795", d: "$1,000", s: "$345" },
          { i: "Liberty Mutual", y: "$1,880", d: "$1,000", s: "$260" },
        ],
      },
    ],
  },
  {
    id: "g-n1",
    kind: "notification",
    title: "your driver’s license at the DMV.",
    icon: "car",
    actions: [{ id: "r", label: "Renew", message: "Renew my license." }],
    dismissible: true,
  },
  {
    id: "g-n2",
    kind: "notification",
    title: "for your United flight to Vienna.",
    icon: "plane",
    actions: [{ id: "c", label: "Check in", message: "Check me in." }],
    dismissible: true,
  },
  {
    id: "g-spend",
    kind: "stat",
    icon: "card",
    title: "Spending • September",
    tone: "paper",
    blocks: [
      { type: "text", lead: true, text: "**$2,312 spent** this month – up 9% on August." },
      {
        type: "stats",
        items: [
          { label: "Spent", value: "$2,312" },
          { label: "vs. August", value: "+9%" },
        ],
      },
      {
        type: "text",
        lead: true,
        text: "Dining out and rideshare are most of the rise. Cutting two subscriptions saves **$47 a month**.",
      },
      { type: "chart", kind: "bar", title: "Daily spending", unit: "$", data: days },
    ],
    actions: [
      {
        id: "cut",
        label: "See where to cut",
        message: "Show me where to cut.",
        variant: "secondary",
      },
    ],
  },
  {
    id: "g-digest",
    kind: "recommendation",
    tone: "glass",
    icon: "video",
    title: "Your YouTube Digest, Nov 12, 2026",
    collapsedHeight: 92,
    blocks: [
      {
        type: "text",
        text: "**1. AI Stockpocalypse, Anthropic Nears RSI?, Prediction Markets vs. Pollsters**",
      },
      {
        type: "text",
        lead: true,
        text: "Big Technology Podcast (Alex Kantrowitz with Ranjan Roy)",
      },
      {
        type: "text",
        text: "Midterms hit AI: Democrats took the House and Senate, and 38 jurisdictions banned or restricted data centers.",
      },
      { type: "text", text: "Data-center build-out doubts hit chip stocks." },
      {
        type: "text",
        lead: true,
        text: "2. The New NASA Mission to Find Life in the Universe — Big Think",
      },
    ],
  },
  {
    id: "g-login",
    kind: "form",
    title: "DoorDash",
    icon: "site:doordash.com",
    blocks: [
      {
        type: "form",
        form: {
          id: "dd-login",
          title: undefined,
          submitLabel: "Login",
          fields: [
            {
              name: "email",
              type: "email",
              label: "Email",
              placeholder: "user@domain.com",
              required: true,
            },
            {
              name: "pw",
              type: "secret",
              secretName: "doordash_password",
              label: "Password",
              required: true,
            },
            { name: "remember", type: "toggle", label: "Keep me signed in" },
          ],
        },
      },
    ],
    footer: "Secured by hark",
  },
  {
    id: "g-trip",
    kind: "form",
    title: "Plan a trip",
    description: "Three quick steps.",
    blocks: [
      {
        type: "form",
        form: {
          id: "trip",
          submitLabel: "Book it",
          confirm: { title: "Send these details?", confirmLabel: "Send" },
          steps: [
            {
              id: "a",
              title: "Where to",
              fields: [
                { name: "dest", type: "text", label: "Destination", required: true },
                {
                  name: "kind",
                  type: "segmented",
                  label: "Trip type",
                  options: [
                    { value: "leisure", label: "Leisure" },
                    { value: "work", label: "Work" },
                  ],
                  default: "leisure",
                },
                {
                  name: "company",
                  type: "text",
                  label: "Company",
                  showIf: { field: "kind", equals: "work" },
                  required: true,
                },
              ],
            },
            {
              id: "b",
              title: "When",
              fields: [
                { name: "date", type: "date", label: "Departure", required: true },
                {
                  name: "bags",
                  type: "multiselect",
                  label: "Extras",
                  options: [
                    { value: "bag", label: "Checked bag" },
                    { value: "seat", label: "Window seat" },
                  ],
                },
                { name: "note", type: "textarea", label: "Notes" },
              ],
            },
          ],
        },
      },
    ],
  },
  {
    id: "g-track",
    kind: "progress",
    icon: "shopping",
    title: "Amazon Orders • This Week",
    description: "Running shoes arrive today – another order lands by Friday.",
    blocks: [
      {
        type: "progress",
        items: [
          {
            label: "Puma Velocity Nitro 5",
            value: 0.75,
            steps: ["Shipped", "In transit", "Delivered"],
            step: 1,
          },
          {
            label: "Bialetti Moka Pot",
            value: 0.2,
            steps: ["Shipped", "In transit", "Delivered"],
            step: 0,
          },
        ],
      },
    ],
    tone: "paper",
  },
];

const insights: PanelSpec = {
  id: "g-ig",
  title: "Instagram + YouTube Insights",
  icons: ["site:youtube.com", "site:instagram.com", "site:open.spotify.com"],
  refresh: "Refresh my Instagram insights.",
  updatedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
  blocks: [
    {
      type: "text",
      lead: true,
      text: "**AI as a working tool**: renting GPUs from chat, AI-built government search. **The investor's lens**: what makes a startup fundable in a crowded market.",
    },
    {
      type: "tabs",
      variant: "pager",
      tabs: [
        {
          id: "h",
          label: "Health tech",
          blocks: [
            {
              type: "list",
              variant: "tiles",
              items: [
                {
                  id: "1",
                  title: "Oura pays $625M to turn rings into care",
                  subtitle: "All-cash deal after IPO delay; 25,000 members per doctor…",
                  meta: "Related: AI primary care • wearables",
                  actions: [{ id: "d1", label: "Discuss", message: "Discuss the Oura deal." }],
                },
                {
                  id: "2",
                  title: "Chris Hemsworth co-founds AI health app",
                  subtitle: "Launched Nov 12 combining records, labs and wearables…",
                  actions: [{ id: "d2", label: "Discuss", message: "Discuss the Hemsworth app." }],
                },
              ],
            },
          ],
        },
        {
          id: "g",
          label: "Gov tech",
          blocks: [
            {
              type: "list",
              variant: "rows",
              items: [
                {
                  id: "3",
                  title: "America.gov’s AI front door covers 29,000 sites",
                  meta: "Sep 29",
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

const finance: PanelSpec = {
  id: "g-fin",
  title: "Spending Report • 6472",
  icon: "card",
  refresh: "Refresh my spending.",
  settings: {
    id: "fin-set",
    fields: [
      {
        name: "budget",
        type: "number",
        label: "Monthly budget",
        default: 2500,
        validate: { min: 0 },
      },
      { name: "alerts", type: "toggle", label: "Alert me near the limit", default: true },
    ],
    submitLabel: "Save",
  },
  blocks: [
    {
      type: "tabs",
      tabs: [
        { id: "m", label: "Month", blocks: [] },
        { id: "w", label: "Week", blocks: [] },
      ].map((t) => ({
        ...t,
        blocks: [
          {
            type: "stats",
            items: [
              { label: "Statement balance", value: t.id === "m" ? "$1,218.63" : "$212.40" },
              { label: "Minimum due", value: "$125.00" },
            ],
          },
          {
            type: "progress",
            items: [
              {
                label: "Budget",
                value: t.id === "m" ? 1218 : 212,
                max: 2500,
                caption: t.id === "m" ? "49% of $2,500" : "8%",
              },
            ],
          },
          { type: "chart", kind: "line", unit: "$", data: days.slice(0, 14) },
        ],
      })),
    },
    {
      type: "list",
      variant: "transactions",
      items: [
        { id: "a", title: "Blue Bottle", subtitle: "Today", value: "-$6.50" },
        { id: "b", title: "Payroll", subtitle: "Dec 1", value: "+$3,200.00" },
        { id: "c", title: "Uber", subtitle: "Nov 30", value: "-$18.20" },
      ],
    },
  ],
  actions: [
    {
      id: "pay",
      label: "Pay now",
      message: "Pay my statement.",
      variant: "primary",
      sensitive: true,
    },
    { id: "stmt", label: "View statement", message: "Show my statement." },
  ],
};

const fitness: PanelSpec = {
  id: "g-run",
  title: "Running • This Week",
  icon: "fitness",
  refresh: "Refresh my running stats.",
  blocks: [
    {
      type: "text",
      lead: true,
      text: "**10.2 of 30 mi** logged this week – pace trending faster at **8:12/mi**, down from 8:26/mi.",
    },
    { type: "progress", items: [{ label: "Weekly goal", value: 10.2, max: 30, caption: "34%" }] },
    { type: "chart", kind: "bar", title: "Weekly mileage", unit: "mi", data: miles },
    {
      type: "list",
      variant: "tasks",
      items: [
        { id: "t1", title: "Long run 8 mi", meta: "Sat" },
        { id: "t2", title: "Tempo 4 mi", meta: "Wed", checked: true },
        { id: "t3", title: "Stretch 15 min" },
      ],
    },
    {
      type: "section",
      title: "Recent workouts",
      blocks: [
        {
          type: "table",
          columns: [
            { key: "d", label: "Date" },
            { key: "mi", label: "Miles", align: "right" },
            { key: "p", label: "Pace", align: "right" },
          ],
          rows: [
            { d: "Dec 1", mi: "4.1", p: "8:09" },
            { d: "Nov 29", mi: "3.4", p: "8:20" },
          ],
        },
      ],
    },
  ],
};

const planner: PanelSpec = {
  id: "g-cal",
  title: "This month",
  icon: "calendar",
  blocks: [
    {
      type: "calendar",
      month: "2026-12",
      marked: [
        { date: "2026-12-04", label: "Dentist 9:30" },
        { date: "2026-12-18", label: "Flight to Vienna" },
        { date: "2026-12-18", label: "Pack" },
      ],
    },
    {
      type: "media",
      title: "Walk",
      subtitle: "Young M.A",
      progress: 0.4,
      actions: [{ id: "play", label: "Play", message: "Play Walk." }],
    },
  ],
};

const states: PanelSpec[] = [
  {
    id: "g-load",
    title: "Syncing Spotify",
    icon: "music",
    loading: true,
    status: { label: "Running", tone: "running" },
  },
  {
    id: "g-err",
    title: "YouTube Digest",
    icon: "video",
    error: "YouTube asked you to sign in again.",
    refresh: "Retry the YouTube digest.",
  },
  {
    id: "g-empty",
    title: "Saved posts",
    icon: "heart",
    empty: "No saved posts yet. Ask me to pull them from Instagram.",
  },
];

const run: ActionRunner = async (a) => {
  await new Promise((r) => setTimeout(r, 500));
  toast(a.message ? `Would say to the agent: “${a.message}”` : a.label);
};

/** Every card and panel type on one page, from specs. Open the app with ?ui-gallery to see it. */
export function UiGallery() {
  return (
    <div className="fixed inset-0 overflow-auto bg-[linear-gradient(160deg,#4a5c88,#6f86b5_45%,#c9d6e8)] p-6 text-fg">
      <ActionProvider run={run}>
        <FormHostProvider
          value={() => async () => {
            await new Promise((r) => setTimeout(r, 600));
            return { ok: true, message: "Sent." };
          }}
        >
          <div className="mx-auto grid max-w-[1180px] grid-cols-1 items-start gap-6 md:grid-cols-[512px_388px_388px]">
            <div className="flex flex-col gap-4">
              {CARDS.map((c) => (
                <CardView key={c.id} spec={c} />
              ))}
            </div>
            <div className="flex flex-col gap-3">
              <PanelView spec={insights} />
              <PanelView spec={finance} />
            </div>
            <div className="flex flex-col gap-3">
              <PanelView spec={fitness} />
              <PanelView spec={planner} />
              {states.map((s) => (
                <PanelView key={s.id} spec={s} />
              ))}
            </div>
          </div>
        </FormHostProvider>
      </ActionProvider>
    </div>
  );
}
