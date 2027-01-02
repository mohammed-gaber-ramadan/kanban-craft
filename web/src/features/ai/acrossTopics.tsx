// What Crafty can be asked across boards: examples, and the reports it writes.
import { BriefcaseIcon, ClockAlertIcon, HistoryIcon, UserIcon, UsersIcon } from "lucide-react";
import { useText } from "@/features/v3/text";
import type { Report } from "@/lib/api-ai";
import type { Topic } from "./Welcome";

export function useReportNames(): Record<Report, string> {
  const { tt } = useText();
  return {
    standup: tt("report.standup", "Daily stand-up"),
    weekly: tt("report.weekly", "Weekly status"),
    progress: tt("report.progress", "Project progress"),
    management: tt("report.management", "Management summary"),
    risks: tt("report.risks", "Risks and blockers"),
    accomplishments: tt("report.accomplishments", "What I completed"),
    upcoming: tt("report.upcoming", "Upcoming work"),
  };
}

export function useAcrossTopics(mine: boolean): Topic[] {
  const { tt } = useText();
  const own: Topic = {
    id: "mine",
    name: tt("across.mine", "My work"),
    about: tt("across.mineAbout", "What you have to do, and in which order."),
    icon: <UserIcon />,
    examples: [
      tt("across.mine1", "What can I realistically finish today?"),
      tt("across.mine2", "Which of my tasks are blocked, and by what?"),
      tt("across.mine3", "Which tasks am I blocking for others?"),
      tt("across.mine4", "Show only my assigned checklist items."),
      tt("across.mine5", "Which of my tasks have no due date?"),
      tt("across.mine6", "Help me plan tomorrow."),
    ],
  };
  const risks: Topic = {
    id: "risks",
    name: tt("across.risks", "Risks"),
    about: tt("across.risksAbout", "See what could go wrong, and why."),
    icon: <ClockAlertIcon />,
    examples: [
      tt("across.risks1", "Which tasks are blocked, and what are they waiting for?"),
      tt("across.risks2", "Which urgent tasks have no assignee?"),
      tt("across.risks3", "Which tasks have exceeded their estimates?"),
      tt("across.risks4", "Which due dates come before what they wait for?"),
    ],
  };
  const time: Topic = {
    id: "time",
    name: tt("across.time", "Dates"),
    about: tt("across.timeAbout", "What happened lately, and what comes next."),
    icon: <HistoryIcon />,
    examples: [
      tt("across.time1", "What deadlines are there in the next seven days?"),
      tt("across.time2", "What changed since yesterday?"),
      tt("across.time3", "What was completed this week?"),
      tt("across.time4", "List the overdue tasks, the most important first."),
    ],
  };
  if (mine) return [own, risks, time];
  return [
    {
      id: "projects",
      name: tt("across.projects", "Projects"),
      about: tt("across.projectsAbout", "See how your projects are doing."),
      icon: <BriefcaseIcon />,
      examples: [
        tt("across.projects1", "Which projects need management attention, and why?"),
        tt("across.projects2", "Which projects have overdue tasks?"),
        tt("across.projects3", "Compare these two projects: … and …"),
        tt("across.projects4", "Which projects need an update?"),
      ],
    },
    own,
    risks,
    time,
    {
      id: "people",
      name: tt("across.people", "People"),
      about: tt("across.peopleAbout", "How the work is spread. Numbers of cards don’t measure anybody’s performance."),
      icon: <UsersIcon />,
      examples: [
        tt("across.people1", "Compare how much open work each person has, in a table."),
        tt("across.people2", "Which cards have nobody on them?"),
      ],
    },
  ];
}
