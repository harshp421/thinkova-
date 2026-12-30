import { CirclePlay, Clock, LockKeyhole, Users } from "lucide-react";
import styles from "./HomeSections.module.css";

const questions = [
  [CirclePlay, "What will my child actually do?", "Learn an idea, play a game that uses it, answer a short check and save a piece of work. Most lessons take 15 to 25 minutes."],
  [Clock, "How much screen time is it?", "About 90 minutes of lessons a week, plus the tutor session. Your child can stop after any lesson and pick it up later."],
  [Users, "Who helps when they get stuck?", "Every game explains what went wrong and lets them try again. Bigger questions go to the tutor at the weekly session."],
  [LockKeyhole, "Do you teach them to use AI safely?", "Yes. The fourth lesson of the AI course is about keeping names, phone numbers and school details out of AI chats."],
] as const;

export function ParentsSection() {
  return (
    <section id="parents" aria-labelledby="parents-title" className={styles.parents}>
      <div className={styles.wrap}>
        <div className={styles.heading}>
          <h2 id="parents-title">For parents</h2>
          <p>Four things you’ll want to <br />know before you say yes.</p>
        </div>
        <div className={styles.questions}>
          {questions.map(([Icon, title, text]) => (
            <article key={title}>
              <Icon size={44} strokeWidth={1.6} aria-hidden />
              <div><h3>{title}</h3><p>{text}</p></div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
