declare module 'geoip-country' {
  export interface GeoIpCountryLookup {
    range?: [number, number];
    country?: string;
    name?: string;
    continent?: string;
  }

  export function lookup(ip: string | number): GeoIpCountryLookup | null;

  const geoipCountry: {
    lookup: typeof lookup;
  };

  export default geoipCountry;
}
