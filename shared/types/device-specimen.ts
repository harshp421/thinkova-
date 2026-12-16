import type { StudentPersona } from "@shared/types/student-persona";

export interface DeviceSpecimenTelemetry {
  studentId: string;
  hardwareKit: {
    model: string;
    serialNumber: string;
    firmwareVersion: string;
    pairedAt: string;
    connectionStatus: "ONLINE_PAIRED" | "DISCONNECTED" | "UPDATING";
    batteryLevelPercentage: number;
    labStation: string;
  };
  clientSpecimen: {
    browserEngine: string;
    webSerialSupported: boolean;
    webUsbSupported: boolean;
    audioInputVerified: boolean;
    videoInputVerified: boolean;
    screenResolution: string;
    diagnosticsPassed: boolean;
  };
  learningPersona: {
    current: StudentPersona;
    traits: string[];
    velocityRatio: number;
    recommendedTrack: string;
  };
}

