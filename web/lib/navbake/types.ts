/** Tipe bersama untuk pipeline geometri dan bake walkable di browser. */

export type Vec3 = [number, number, number];

export type NavObjectData = {
  id: number;
  name: string;
  shape: "plane" | "box";
  role: "walkable" | "obstacle" | "no_walk" | "ignore" | "none";
  occluder: boolean;
  center: Vec3;
  size: Vec3;
  yaw_deg: number;
};

export type NavParams = {
  agent_radius_m: number;
  agent_height_m: number;
  step_height_m: number;
  max_slope_deg: number;
  cell_height_m: number;
};

export type GridGeom = {
  origin: [number, number];
  cell_m: number;
  width: number;
  height: number;
};
