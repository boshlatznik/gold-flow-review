-- משטח מעורב ביציאה מהשטאנץ (הבעלים 13.12: "ביציאה מהשטאנץ יוצא שילוט לפי מספר הסוגים על המשטח, צריך לבצע תכנון לשילוט מעורב";
-- בחר סקיצה 1: שלט מעורב אחד, וסריקה בתחנה הבאה מציגה את הסוגים לבחירה).
-- group_id: בשלט של בן (kind 'job') — המזהה של שורת המשטח הפיזי (pallets.id של המשטח שיצא מהגיליון), שעליו הוא יושב יחד עם
-- בנים אחרים. null = שלט רגיל, כמו קודם. הוספה בלבד, בלי מילוי לאחור.
alter table pallets add column if not exists group_id text;
create index if not exists pallets_group_id_idx on pallets (group_id) where group_id is not null;
