// All links are made up; none is ever opened.
import { describe, expect, it } from "vitest";
import { readLocation } from "./map-links";

const at = (lat: number, lng: number) => ({ at: { lat, lng } });
const G = "https://www.google.com/maps";

describe("coordinates typed by hand", () => {
  it.each([
    ["52.52, 13.405", 52.52, 13.405],
    ["52.52,13.405", 52.52, 13.405],
    ["52.52 13.405", 52.52, 13.405],
    ["52.52; 13.405", 52.52, 13.405],
    ["(-33.8568, 151.2153)", -33.8568, 151.2153],
    ["  -90, -180 ", -90, -180],
    ["0, 0", 0, 0],
    ["geo:52.52,13.405?z=12", 52.52, 13.405],
  ])("%s", (text, lat, lng) => expect(readLocation(text)).toEqual(at(lat, lng)));

  it("reads degrees, minutes and seconds", () => {
    const r = readLocation(`33°51'24.5"S 151°12'55.1"E`);
    expect(r && "at" in r && r.at.lat).toBeCloseTo(-33.856806, 5);
    expect(r && "at" in r && r.at.lng).toBeCloseTo(151.215306, 5);
  });

  it.each(["95, 20", "10, 181", "123.5, 20", "52.52", "somewhere nice", "52.52, 13.405, 17", "Route 66, 12"])("refuses %s", (text) =>
    expect(readLocation(text)).toEqual({ problem: "invalid" }),
  );

  it("says nothing about an empty box", () => expect(readLocation("  ")).toBeNull());
});

describe("Google Maps links with one place or pin", () => {
  it("uses the pin, not the middle of the visible map", () =>
    expect(readLocation(`${G}/place/Example+Hall/@10.5,20.5,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x1!8m2!3d11.25!4d21.25!16s%2Fg%2F1`)).toEqual(at(11.25, 21.25)));

  it.each([
    ["a pin with an encoded data part", `${G}/place/X/@10.5,20.5,17z/data=%213m1%214b1%218m2%213d11.25%214d21.25`],
    ["a pin without a middle", `${G}/place/X/data=!4m2!3m1!8m2!3d11.25!4d21.25`],
    ["a dropped pin named by its coordinates", `${G}/place/11.25,21.25/@10.5,20.5,17z`],
    ["a dropped pin shared from a phone", `${G}/search/11.25,+21.25?entry=tts`],
    ["q=", "https://maps.google.com/?q=11.25,21.25"],
    ["q=loc:", "https://maps.google.com/maps?q=loc:11.25,21.25"],
    ["q= with a label", "https://maps.google.com/maps?q=11.25,21.25(Example)&z=15"],
    ["query= with an encoded comma", `${G}/search/?api=1&query=11.25%2C21.25`],
    ["q= beside the middle of the map", "https://maps.google.com/maps?ll=10.5,20.5&q=11.25,21.25"],
    ["another country's address", "https://www.google.co.uk/maps/place/X/@1,2,3z/data=!8m2!3d11.25!4d21.25"],
    ["no https in front", "www.google.com/maps/place/11.25,21.25"],
    ["text around it", `Example Hall\n${G}?q=11.25,21.25`],
  ])("reads %s", (_, link) => expect(readLocation(link)).toEqual(at(11.25, 21.25)));

  it("reads a dropped pin written in degrees", () => {
    const r = readLocation(`${G}/place/11%C2%B015'00.0%22N+21%C2%B015'00.0%22W/@10.5,20.5,17z`);
    expect(r).toEqual(at(11.25, -21.25));
  });
});

describe("Google Maps links without a single spot", () => {
  it.each([
    ["an area", `${G}/@10.5,20.5,15z`],
    ["an area with map settings", `${G}/@10.5,20.5,15z/data=!5m1!1e4?entry=ttu`],
    ["a street view", `${G}/@10.5,20.5,3a,75y,90h,90t/data=!3m6!1e1!3m4!1sabc!2e0`],
    ["a place whose pin is missing", `${G}/place/Example+Hall/@10.5,20.5,17z`],
    ["a text search", `${G}/search/coffee/@10.5,20.5,15z`],
    ["a searched address", `${G}/search/?api=1&query=Route+66,+12`],
    ["an old area link", "https://maps.google.com/?ll=10.5,20.5&z=15"],
    ["a centred map", `${G}/@?api=1&map_action=map&center=10.5,20.5`],
    ["a route", `${G}/dir/11.25,21.25/12.25,22.25/@11,21,10z`],
    ["a route with pins in its data", `${G}/dir/A/B/@10,20,9z/data=!4m2!8m2!3d11.25!4d21.25`],
    ["two different pins", `${G}/place/X/data=!8m2!3d11.25!4d21.25!8m2!3d12.25!4d22.25`],
    ["a pin off the globe", `${G}/place/X/data=!8m2!3d95.5!4d21.25`],
    ["a place id", `${G}/place/?q=place_id:abc123`],
    ["a customer id", "https://maps.google.com/?cid=1234567890"],
  ])("refuses %s", (_, link) => expect(readLocation(link)).toEqual({ problem: "no_pin" }));
});

describe("short links", () => {
  it.each(["https://maps.app.goo.gl/AbCdEf123456", "https://goo.gl/maps/AbCdEf", "maps.app.goo.gl/AbCdEf123456", "Example Hall https://maps.app.goo.gl/AbC"])("%s has to be opened first", (link) =>
    expect(readLocation(link)).toEqual({ problem: "short" }),
  );
});

describe("other maps", () => {
  it("reads an OpenStreetMap marker, not its visible area", () =>
    expect(readLocation("https://www.openstreetmap.org/?mlat=11.25&mlon=21.25#map=15/10.5/20.5")).toEqual(at(11.25, 21.25)));
  it("refuses an OpenStreetMap area", () => expect(readLocation("https://www.openstreetmap.org/#map=15/10.5/20.5")).toEqual({ problem: "no_pin" }));
  it("reads a pair given on its own", () => expect(readLocation("https://maps.apple.com/?ll=11.25,21.25&q=Example")).toEqual(at(11.25, 21.25)));
});
