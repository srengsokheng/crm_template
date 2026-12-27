import { describe, expect, it } from 'vitest';
import { NotACalendar, readBusy, type BusyOptions } from '../src/lib/icsBusy.ts';

const cal = (...lines: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR', ''].join('\r\n');
const event = (...lines: string[]) => ['BEGIN:VEVENT', 'UID:one@test', ...lines, 'END:VEVENT'].join('\r\n');
const range = (from: string, until: string) => ({ from: Date.parse(from), until: Date.parse(until) });
const JAN = range('2027-01-01T00:00:00Z', '2027-02-01T00:00:00Z');
/** Busy times as "2027-01-05T02:00Z/30" (minutes). */
const busy = (text: string, o: Partial<BusyOptions> = {}) => readBusy(text, { ...JAN, tz: 'Asia/Phnom_Penh', me: ['sokha@shop.test'], ...o })
  .busy.map((b) => `${new Date(b.start).toISOString().slice(0, 16)}Z/${(b.end - b.start) / 60_000}`);

describe('busy times of a calendar file', () => {
  it('reads UTC, named zones, times without a zone, durations and whole days', () => {
    expect(busy(cal(
      event('DTSTART:20270105T020000Z', 'DTEND:20270105T023000Z'),
      event('DTSTART;TZID=Asia/Tokyo:20270106T090000', 'DTEND;TZID=Asia/Tokyo:20270106T100000'),
      event('DTSTART:20270107T090000', 'DURATION:PT1H30M'),
      event('DTSTART;VALUE=DATE:20270110', 'DTEND;VALUE=DATE:20270112'),
      event('DTSTART;VALUE=DATE:20270120'),
      event('DTSTART:20270121T020000Z'), // a moment without a length
    ))).toEqual(['2027-01-05T02:00Z/30', '2027-01-06T00:00Z/60', '2027-01-07T02:00Z/90', '2027-01-09T17:00Z/2880', '2027-01-19T17:00Z/1440']);
    // The calendar's own zone comes first, then the person's.
    expect(busy(cal('X-WR-TIMEZONE:Europe/Paris', event('DTSTART:20270107T090000', 'DURATION:PT1H')))).toEqual(['2027-01-07T08:00Z/60']);
  });

  it('leaves out what does not make someone busy: free, canceled, declined, our own meetings', () => {
    const at = ['DTSTART:20270105T020000Z', 'DTEND:20270105T030000Z'];
    expect(busy(cal(event(...at, 'TRANSP:TRANSPARENT')))).toEqual([]);
    expect(busy(cal(event(...at, 'STATUS:CANCELLED')))).toEqual([]);
    expect(busy(cal(event(...at, 'X-MICROSOFT-CDO-BUSYSTATUS:FREE')))).toEqual([]);
    expect(busy(cal(event(...at, 'X-MICROSOFT-CDO-BUSYSTATUS:TENTATIVE')))).toEqual(['2027-01-05T02:00Z/60']);
    const declined = (who: string) => event(...at, `ATTENDEE;CN="Sokha; Chan";PARTSTAT=DECLINED;X-NUM-GUESTS=0:mail\r\n to:${who}`);
    expect(busy(cal(declined('Sokha@shop.test')))).toEqual([]);
    expect(busy(cal(declined('someone@else.test')))).toEqual(['2027-01-05T02:00Z/60']);
    expect(busy(cal('X-WR-CALNAME:private@mail.test', declined('private@mail.test')))).toEqual([]); // Google names the calendar after the address
    expect(busy(cal(event(...at)), { own: (uid) => uid === 'one@test' })).toEqual([]);
  });

  it('repeats: weekly with exceptions, a changed date and a canceled date, as Google writes it', () => {
    expect(busy(cal(
      event('DTSTART;TZID=Asia/Phnom_Penh:20261201T090000', 'DTEND;TZID=Asia/Phnom_Penh:20261201T100000', 'RRULE:FREQ=WEEKLY;BYDAY=TU,TH',
        'EXDATE;TZID=Asia/Phnom_Penh:20270107T090000', 'BEGIN:VALARM', 'TRIGGER:-PT10M', 'DURATION:PT5M', 'END:VALARM'),
      event('RECURRENCE-ID;TZID=Asia/Phnom_Penh:20270112T090000', 'DTSTART;TZID=Asia/Phnom_Penh:20270112T140000', 'DTEND;TZID=Asia/Phnom_Penh:20270112T150000'),
      event('RECURRENCE-ID;TZID=Asia/Phnom_Penh:20270114T090000', 'DTSTART;TZID=Asia/Phnom_Penh:20270114T090000', 'DTEND;TZID=Asia/Phnom_Penh:20270114T100000', 'STATUS:CANCELLED'),
    ))).toEqual(['2027-01-05T02:00Z/60', '2027-01-12T07:00Z/60', '2027-01-19T02:00Z/60', '2027-01-21T02:00Z/60', '2027-01-26T02:00Z/60', '2027-01-28T02:00Z/60']);
  });

  it('knows the usual ways to repeat', () => {
    const starts = (rule: string, start = '20260101T010000Z', o: Partial<BusyOptions> = {}) => busy(cal(event(`DTSTART:${start}`, 'DURATION:PT1H', `RRULE:${rule}`)), { tz: 'UTC', ...o }).map((b) => b.slice(5, 10));
    expect(starts('FREQ=DAILY;INTERVAL=10')).toEqual(['01-06', '01-16', '01-26']);
    expect(starts('FREQ=DAILY;COUNT=368')).toEqual(['01-01', '01-02', '01-03']);
    expect(starts('FREQ=DAILY;UNTIL=20270102T010000Z')).toEqual(['01-01', '01-02']);
    expect(starts('FREQ=DAILY;UNTIL=20270102')).toEqual(['01-01', '01-02']);
    expect(starts('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;WKST=SU', '20261228T010000Z')).toEqual(['01-11', '01-25']);
    expect(starts('FREQ=MONTHLY;BYDAY=2TU')).toEqual(['01-12']);
    expect(starts('FREQ=MONTHLY;BYDAY=-1FR')).toEqual(['01-29']);
    expect(starts('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1')).toEqual(['01-29']);
    expect(starts('FREQ=MONTHLY;BYMONTHDAY=-1,15')).toEqual(['01-15', '01-31']);
    expect(starts('FREQ=MONTHLY', '20261031T010000Z', range('2027-01-01T00:00:00Z', '2027-04-01T00:00:00Z'))).toEqual(['01-31', '03-31']); // no 31 February
    expect(starts('FREQ=YEARLY', '20200120T010000Z')).toEqual(['01-20']);
    expect(starts('FREQ=YEARLY;BYMONTH=1;BYDAY=3MO', '20200120T010000Z')).toEqual(['01-18']);
    expect(starts('FREQ=WEEKLY;BYDAY=MO;UNTIL=20270112T000000Z', '20270101T010000Z')).toEqual(['01-01', '01-04', '01-11']); // the first date is no Monday
    expect(starts('FREQ=WEEKLY;UNTIL=20261231T000000Z', '20270105T010000Z')).toEqual([]); // ended before it began
    const more = cal(event('DTSTART:20270105T020000Z', 'DURATION:PT1H', 'RDATE:20270108T020000Z,20270109T020000Z'));
    expect(busy(more)).toEqual(['2027-01-05T02:00Z/60', '2027-01-08T02:00Z/60', '2027-01-09T02:00Z/60']);
  });

  it('keeps the local time when the clock changes, also for zones described in the file (Outlook)', () => {
    const spring = range('2027-03-22T00:00:00Z', '2027-04-06T00:00:00Z');
    const weekly = (tzid: string) => event(`DTSTART;TZID=${tzid}:20270104T090000`, `DTEND;TZID=${tzid}:20270104T100000`, 'RRULE:FREQ=WEEKLY;BYDAY=MO');
    const want = ['2027-03-22T08:00Z/60', '2027-03-29T07:00Z/60', '2027-04-05T07:00Z/60'];
    expect(busy(cal(weekly('Europe/Paris')), spring)).toEqual(want);
    const once = (wall: string) => busy(cal(event(`DTSTART;TZID=Europe/Paris:${wall}`, 'DURATION:PT15M')), range('2027-01-01T00:00:00Z', '2028-01-01T00:00:00Z'));
    expect(once('20271031T023000')).toEqual(['2027-10-31T00:30Z/15']); // comes twice that night: the first
    expect(once('20270328T023000')).toEqual(['2027-03-28T01:30Z/15']); // doesn't exist: half an hour after the change
    expect(busy(cal(weekly('/mozilla.org/20050126_1/Europe/Paris')), spring)).toEqual(want);
    const outlook = ['BEGIN:VTIMEZONE', 'TZID:Romance Standard Time', 'BEGIN:STANDARD', 'DTSTART:16010101T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100',
      'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10', 'END:STANDARD', 'BEGIN:DAYLIGHT', 'DTSTART:16010101T020000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200',
      'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3', 'END:DAYLIGHT', 'END:VTIMEZONE'];
    expect(busy(cal(...outlook, weekly('Romance Standard Time')), spring)).toEqual(want);
    expect(busy(cal(weekly('Romance Standard Time'), ...outlook), spring)).toEqual(want); // wherever the zone is in the file
  });

  it('joins overlapping times, and says what it could not read', () => {
    const r = readBusy(cal('X-WR-CALNAME:Work\\, private',
      event('DTSTART:20270105T020000Z', 'DTEND:20270105T040000Z'), event('DTSTART:20270105T030000Z', 'DTEND:20270105T050000Z'),
      event('DTSTART:20270106T020000Z', 'DTEND:20270106T030000Z', 'RRULE:FREQ=HOURLY'), event('DTSTART:not a date', 'DTEND:20270106T030000Z')), { ...JAN, tz: 'UTC', me: [] });
    expect(r).toEqual({ name: 'Work, private', skipped: 1, busy: [
      { start: Date.parse('2027-01-05T02:00Z'), end: Date.parse('2027-01-05T05:00Z') }, { start: Date.parse('2027-01-06T02:00Z'), end: Date.parse('2027-01-06T03:00Z') }] });
    expect(() => readBusy('<!doctype html><title>Sign in</title>', { ...JAN, tz: 'UTC', me: [] })).toThrow(NotACalendar);
  });

  it('keeps only the asked time of long events, and ignores absurd ones', () => {
    expect(busy(cal(event('DTSTART:20260601T000000Z', 'DTEND:20270103T000000Z'), event('DTSTART:20270130T000000Z', 'DTEND:20290101T000000Z')))).toEqual(['2027-01-01T00:00Z/2880', '2027-01-30T00:00Z/2880']);
    expect(busy(cal(event('DTSTART:20270105T020000Z', `DURATION:P${'9'.repeat(400)}W`), event('DTSTART;VALUE=DATE:20270105', 'DURATION:P99999999999D')))).toEqual([]);
  });

  it('is quick, whatever the file says', () => {
    const endless = Array.from({ length: 300 }, (_, i) => event(`DTSTART:19000101T0${i % 10}0000Z`, 'DURATION:PT1M', 'RRULE:FREQ=DAILY;COUNT=999999'));
    const t = performance.now();
    const r = readBusy(cal(...endless), { ...JAN, tz: 'UTC', me: [] });
    expect(r.skipped).toBeGreaterThan(200);
    const oddZone = ['BEGIN:VTIMEZONE', 'TZID:Odd', 'BEGIN:STANDARD', 'DTSTART:16010101T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'RRULE:FREQ=YEARLY;BYDAY=SU,MO,TU,WE,TH,FR,SA', 'END:STANDARD', 'END:VTIMEZONE'];
    readBusy(cal(...oddZone, ...Array.from({ length: 2000 }, () => event('DTSTART;TZID=Odd:20100101T000000', 'DURATION:PT1H', 'RRULE:FREQ=DAILY;UNTIL=20300101T000000Z'))), { ...range('2027-01-01T00:00:00Z', '2028-02-01T00:00:00Z'), tz: 'UTC', me: [] });
    readBusy(`BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nATTENDEE${';A="b"'.repeat(20_000)}${';A=b,b'.repeat(20_000)}\r\nEND:VEVENT\r\n`, { ...JAN, tz: 'UTC', me: [] });
    expect(performance.now() - t).toBeLessThan(3000);
  });
});
