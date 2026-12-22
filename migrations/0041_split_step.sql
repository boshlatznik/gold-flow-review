-- איפה מתבצע הפיצול (שטאנץ). כשהשטאנץ מופיע פעמיים בניתוב (מעבר שני / Rework), split מסמן באיזה מעבר
-- הפקע מתפצלת (קומבינציה נסגרת והבנים יוצאים לרצפה). כשאף שלב לא מסומן — השטאנץ הראשון, כמו קודם.
alter table route_steps add column if not exists split boolean not null default false;
